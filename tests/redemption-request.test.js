const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const account = { uid: "123", region: "test", cookie: "test-cookie", redeemCode: true };
const response = (retcode = 0, message = "OK") => ({ statusCode: 200, body: { retcode, message } });
const options = (code, overrides = {}) => ({
	searchParams: { game_biz: "nap_global", ...account, cdkey: code, ...overrides }
});

const harness = (store = new Map()) => {
	let now = 0;
	const calls = [];
	const modules = new Map();
	const state = { respond: async () => response(), accounts: [{ ...account, platform: "nap" }]};
	const app = {
		Cache: {
			get: async key => structuredClone(store.get(key)),
			set: async ({ key, value }) => store.set(key, structuredClone(value)),
			delete: async key => store.delete(key)
		},
		Config: { get: () => "en-us" },
		Error,
		Date,
		Logger: { info () {}, log () {}, debug () {} },
		HoyoLab: {
			parseCookie: () => "test-cookie",
			getActiveAccounts: ({ whitelist } = {}) => state.accounts.filter(acc => !whitelist || acc.platform === whitelist),
			isExpiredLogin: reason => /log in/i.test(reason ?? ""),
			refreshStoredCookies: async () => false
		},
		Utils: { escapeCharacters: value => value },
		Platform: { getForAccount: () => [], getEmbedPlatforms: () => []},
		Got: async (name, data) => {
			if (name === "API") {
				return { statusCode: 200, body: { active: []} };
			}
			calls.push({ at: now, ...data });
			return await state.respond(data);
		}
	};
	const load = (filename) => {
		filename = path.resolve(root, filename);
		if (modules.has(filename)) {
			return modules.get(filename).exports;
		}
		const module = { exports: {} };
		modules.set(filename, module);
		const localRequire = createRequire(filename);
		const requireModule = specifier => {
			if (specifier === "node:timers/promises") {
				return { setTimeout: async ms => {
					now += ms;
				} };
			}
			if (specifier.startsWith(".") && !specifier.includes("localization")) {
				return load(localRequire.resolve(specifier));
			}
			return localRequire(specifier);
		};
		vm.runInNewContext(readFileSync(filename, "utf8"), {
			module,
			require: requireModule,
			app,
			Date: class extends Date { static now () { return now; } }
		}, { filename });
		return module.exports;
	};
	return { load, calls, state, store, request: load("hoyolab-modules/redemption-request.js") };
};

for (const game of ["genshin", "starrail", "zenless", "petit"]) {
	test(`${game}: public and reward redemptions use the same queue`, async () => {
		const h = harness();
		const publicCodes = h.load(`crons/code-redeem/${game}.js`);
		const RewardCode = h.load(`hoyolab-modules/${game}/redeem-code.js`);
		const rewardCodes = new RewardCode({ config: { url: { redemption: "https://example.test/redeem" } } });
		await Promise.all([
			publicCodes.redeemCodes(account, { code: "PUBLIC" }),
			rewardCodes.redeemCode(account, "REWARD")
		]);
		assert.equal(h.calls.length, 2);
		const firstParams = h.calls[0].searchParams ?? h.calls[0].json;
		const secondParams = h.calls[1].searchParams ?? h.calls[1].json;
		assert.equal(secondParams.cdkey, "REWARD");
		assert.ok(h.calls[1].at - h.calls[0].at >= 6000);
		assert.equal(firstParams.game_biz, secondParams.game_biz);
	});
}

test("waits for HoYo's cooldown before retrying and before the next queued code", async () => {
	const h = harness();
	h.state.respond = async () => h.calls.length === 1
		? response(-2016, "Redemption in cooldown. Please try again in 12 seconds.")
		: response();
	await Promise.all([h.request(options("FIRST")), h.request(options("SECOND"))]);
	assert.deepEqual(h.calls.map(call => call.searchParams.cdkey), ["FIRST", "FIRST", "SECOND"]);
	assert.deepEqual(h.calls.map(call => call.at), [0, 13000, 19000]);
});

test("a blocked account does not block a different UID, region or game", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async data => data.searchParams.cdkey === "BLOCKED" ? await blocked : response();
	const first = h.request(options("BLOCKED"));
	await Promise.all([
		h.request(options("OTHER_UID", { uid: "456" })),
		h.request(options("OTHER_REGION", { region: "other" })),
		h.request(options("OTHER_GAME", { game_biz: "hkrpg_global" }))
	]);
	assert.equal(h.calls.length, 4);
	assert.ok(h.calls.every(call => call.at === 0));
	release(response());
	await first;
});

test("exhausted cooldown retries survive restart and redeem without new public codes", async () => {
	const h = harness();
	h.state.respond = async () => response(-2016, "Redemption in cooldown");
	const failed = await h.request(options("REWARD"), { persist: true });
	assert.equal(failed.body.retcode, -2016);
	assert.equal(h.calls.length, 3);
	assert.deepEqual(h.calls.map(call => call.at), [0, 6000, 12000]);
	const restarted = harness(h.store);
	const cron = restarted.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({});
	assert.equal(result.success.length, 1);
	assert.equal(result.success[0].code.code, "REWARD");
	assert.equal(restarted.calls.length, 1);
	assert.equal((await restarted.request.getPendingCodes("nap_global", account)).length, 0);
});

test("a request exception keeps its code and releases the queue", async () => {
	const h = harness();
	h.state.respond = async () => {
		if (h.calls.length === 1) {
			throw new Error("Connection reset");
		}
		return response();
	};
	const first = h.request(options("REWARD"), { persist: true });
	const second = h.request(options("NEXT"));
	await assert.rejects(first, /Connection reset/);
	await second;
	assert.ok(h.calls[1].at >= 6000);
	assert.deepEqual(Array.from(await h.request.getPendingCodes("nap_global", account)), ["REWARD"]);
});

test("the scheduled job retries saved codes when every public feed is empty", async () => {
	const h = harness();
	h.state.respond = async () => ({ statusCode: 502 });
	await h.request(options("REWARD"), { persist: true });
	h.state.respond = async () => response();
	await h.load("crons/code-redeem/index.js").code();
	assert.equal(h.calls.length, 2);
	assert.equal(h.calls[1].searchParams.cdkey, "REWARD");
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("reward codes are saved while waiting behind another request", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async data => data.searchParams.cdkey === "FIRST" ? await blocked : response();
	const first = h.request(options("FIRST"), { persist: true });
	const second = h.request(options("SECOND"), { persist: true });
	let pending = [];
	for (let attempt = 0; attempt < 20; attempt++) {
		pending = Array.from(await h.request.getPendingCodes("nap_global", account));
		if (pending.length === 2 && h.calls.length === 1) {
			break;
		}
	}
	assert.deepEqual(pending, ["FIRST", "SECOND"]);
	assert.equal(h.calls.length, 1);
	release(response());
	await Promise.all([first, second]);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("pending codes are deduplicated against the public feed and respect redeemCode", async () => {
	const h = harness();
	h.state.respond = async () => ({ statusCode: 502, body: "Bad gateway" });
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	h.state.accounts[0].redeemCode = false;
	await cron.checkAndRedeem({ zenless: [{ code: "REWARD" }]});
	assert.equal(h.calls.length, 1);
	h.state.accounts[0].redeemCode = true;
	h.state.respond = async () => response();
	await cron.checkAndRedeem({ zenless: [{ code: "reward" }]});
	assert.equal(h.calls.length, 2);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

for (const [retcode, message, kept] of [
	[0, "OK", false],
	[-2001, "Expired", false],
	[-2003, "Invalid", false],
	[-2006, "Usage limit", false],
	[-2017, "Already used", false],
	[-2011, "Level too low", false],
	[-1048, "API system is busy, please try again later.", true],
	[-1071, "Not logged in", true],
	[-100, "Please log in", true]
]) {
	test(`pending code handling for retcode ${retcode}`, async () => {
		const h = harness();
		h.state.respond = async () => response(retcode, message);
		await h.request(options("REWARD"), { persist: true });
		assert.equal(h.calls.length, 1);
		assert.equal((await h.request.getPendingCodes("nap_global", account)).length, kept ? 1 : 0);
	});
}

test("server-busy reward codes stay pending until a later run succeeds", async () => {
	const h = harness();
	h.state.respond = async () => response(-1048, "API system is busy, please try again later.");
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	const failed = await cron.checkAndRedeem({});
	assert.equal(failed.failed.length, 1);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 1);
	h.state.respond = async () => response();
	const retried = await cron.checkAndRedeem({});
	assert.equal(retried.success.length, 1);
	assert.equal(h.calls.length, 3);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("permanently failed saved codes are not retried by later runs", async () => {
	const h = harness();
	h.state.respond = async () => ({ statusCode: 502 });
	await h.request(options("REWARD"), { persist: true });
	const cron = h.load("crons/code-redeem/utils.js");
	h.state.respond = async () => response(-2011, "Level too low");
	await cron.checkAndRedeem({});
	await cron.checkAndRedeem({});
	assert.equal(h.calls.length, 2);
	assert.equal((await h.request.getPendingCodes("nap_global", account)).length, 0);
});

test("the scheduled job skips a saved code that another request redeems first", async () => {
	const h = harness();
	let release;
	const blocked = new Promise(resolve => {
		release = resolve;
	});
	h.state.respond = async () => await blocked;
	const reward = h.request(options("REWARD"), { persist: true });
	while ((await h.request.getPendingCodes("nap_global", account)).length === 0) {
		await new Promise(resolve => setImmediate(resolve));
	}
	const run = h.load("crons/code-redeem/utils.js").checkAndRedeem({});
	release(response());
	await reward;
	const result = await run;
	assert.equal(h.calls.length, 1);
	assert.equal(result.success.length, 0);
	assert.equal(result.failed.length, 0);
});

test("redeemRegions redeems public codes once per selected server, main server first", async () => {
	const h = harness(new Map([["genshin-code", ["OLD"]]]));
	h.state.accounts = [{
		...account,
		platform: "genshin",
		redeemTargets: [
			{ uid: "201", region: "os_asia" },
			{ uid: "301", region: "os_euro" }
		]
	}];
	const cron = h.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({ genshin: [{ code: "PUBLIC" }]});
	assert.deepEqual(h.calls.map(call => [call.searchParams.uid, call.searchParams.region]), [["201", "os_asia"], ["301", "os_euro"]]);
	assert.equal(result.success.length, 2);
	await cron.checkAndRedeem({ genshin: [{ code: "PUBLIC" }]});
	assert.equal(h.calls.length, 2);
});

test("redeemRegions backfills active codes on new servers and stays silent when a server already used them", async () => {
	const h = harness(new Map([["genshin-code", ["OLD", "SEEN"]], ["genshin-code:os_asia:201", ["SEEN"]]]));
	h.state.accounts = [{
		...account,
		platform: "genshin",
		redeemTargets: [
			{ uid: "201", region: "os_asia" },
			{ uid: "301", region: "os_euro" }
		]
	}];
	h.state.respond = async (data) => data.searchParams.cdkey === "OLD" ? response(-2017, "Already in use") : response();
	const cron = h.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({ genshin: [{ code: "SEEN" }, { code: "OLD" }]});
	assert.deepEqual(h.calls.map(call => [call.searchParams.region, call.searchParams.cdkey]), [["os_asia", "OLD"], ["os_euro", "SEEN"], ["os_euro", "OLD"]]);
	assert.equal(result.success.length, 1);
	assert.equal(result.failed.length, 0);
	await cron.checkAndRedeem({ genshin: [{ code: "SEEN" }, { code: "OLD" }]});
	assert.equal(h.calls.length, 3);
});

test("single-use codes go to the main server", async () => {
	const h = harness();
	const RewardCode = h.load("hoyolab-modules/genshin/redeem-code.js");
	const rewardCodes = new RewardCode({ config: { url: { redemption: "https://example.test/redeem" } } });
	await rewardCodes.redeemCode({ ...account, redeemTargets: [{ uid: "201", region: "os_asia" }, { uid: "301", region: "os_euro" }]}, "MIMO");
	assert.deepEqual(h.calls.map(call => [call.searchParams.uid, call.searchParams.region]), [["201", "os_asia"]]);
});

test("manual redeem command redeems on every configured server, main server first", async () => {
	const HoyoLab = require("../hoyolab-modules/template.js");
	const calls = [];
	const platform = { redeemCode: async (acc) => {
		calls.push([acc.uid, acc.region, acc.redeemTargets]);
		return acc.region === "os_euro" ? { success: false, message: "Already in use" } : { success: true, message: "OK" };
	} };
	const targets = [{ uid: "201", region: "os_asia" }, { uid: "301", region: "os_euro" }];
	const original = { get: HoyoLab.get, getActiveAccounts: HoyoLab.getActiveAccounts };
	HoyoLab.get = () => platform;
	HoyoLab.getActiveAccounts = () => [{ ...account, redeemTargets: targets }];
	try {
		const res = await HoyoLab.redeemCode("genshin", "123", "CODE");
		assert.deepEqual(calls, [["201", "os_asia", undefined], ["301", "os_euro", undefined]]);
		assert.equal(res.success, false);
		assert.equal(res.data.reason, "SEA (201): OK; EU (301): Already in use");
	}
	finally {
		Object.assign(HoyoLab, original);
	}
});

test("petit: checkAndRedeem redeems public codes with POST JSON payload and handles captcha risk", async () => {
	const h = harness(new Map([["petit-code", ["OLD"]]]));
	h.state.accounts = [{
		...account,
		platform: "petit",
		uid: "90001",
		region: "prod_official_us",
		game: { name: "Petit Planet", short: "PP" }
	}];
	h.state.respond = async (data) => data.json.cdkey === "CAPTCHA"
		? { statusCode: 200, body: { retcode: 0, message: "OK", data: { gee_test_param: { should_pop_verify: true } } } }
		: response();

	const cron = h.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({
		petit: [
			{ code: "PTPL1204", rewards: ["Curio Sea Whistle ×10"] },
			{ code: "CAPTCHA", rewards: [] }
		]
	});

	assert.equal(h.calls.length, 2);
	assert.equal(h.calls[0].url, "https://hyg-sdk-os.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk");
	assert.equal(h.calls[0].method, "POST");
	assert.equal(h.calls[0].headers.Origin, "https://planet.hoyoverse.com");
	assert.equal(h.calls[0].headers.Referer, "https://planet.hoyoverse.com/");
	assert.equal(h.calls[0].json.game_biz, "hyg_global");
	assert.equal(h.calls[0].json.uid, "90001");
	assert.equal(h.calls[0].json.region, "prod_official_us");
	assert.equal(h.calls[0].json.platform, "4");
	assert.ok(h.calls[0].json.device_uuid);
	assert.equal(result.success.length, 1);
	assert.equal(result.success[0].code.code, "PTPL1204");
	assert.equal(result.failed.length, 1);
	assert.equal(result.failed[0].code.code, "CAPTCHA");
	assert.match(result.failed[0].reason, /Captcha/i);
	const message = cron.buildMessage("failed", result.failed[0]);
	assert.match(message.telegram, /https:\/\/planet\.hoyoverse\.com\/en-us\/redeem\?code=CAPTCHA/);
});

test("petit: region mapping recognizes prod_official_us and prod_official_eu", () => {
	const HoyoLab = require("../hoyolab-modules/template.js");
	assert.equal(HoyoLab.getRegion("prod_official_us"), "NA");
	assert.equal(HoyoLab.getRegion("prod_official_eu"), "EU");
	assert.equal(HoyoLab.getRegion("prod_official_asia"), "SEA");
	assert.equal(HoyoLab.getRegion("prod_official_cht"), "TW/HK/MO");
});

test("petit: Google Apps Script redeems via POST JSON with Petit Planet region mapping", async () => {
	const requests = [];
	const context = vm.createContext({
		console,
		PropertiesService: {
			getScriptProperties: () => ({
				getProperty: () => null,
				setProperty: () => {},
				deleteProperty: () => {}
			})
		},
		Utilities: {
			getUuid: () => "test-uuid",
			sleep: () => {},
			computeDigest: () => [1, 2, 3],
			DigestAlgorithm: { SHA_256: "SHA_256" }
		},
		UrlFetchApp: {
			fetch: (url, options) => {
				requests.push({ url, options });
				return {
					getResponseCode: () => 200,
					getContentText: () => JSON.stringify({ retcode: 0, message: "OK", data: { msg: "OK" } })
				};
			}
		}
	});
	vm.runInContext(readFileSync(path.resolve(root, "services/google-script/index.js"), "utf8"), context);
	const res = await vm.runInContext(`
		(async () => {
			const game = new Game("petit", { data: ["ltuid_v2=1; ltoken_v2=a; ltmid_v2=b; cookie_token_v2=c"] });
			const region = game.fixRegion("prod_official_eu");
			const result = await game.redeemCode({ uid: "90001", nickname: "Nova", region, cookie: "cookie_token_v2=c; ltuid_v2=1" }, { code: "PTPL1204", rewards: ["Curio Sea Whistle ×10"] });
			return {
				unsupported: CODE_REDEMPTION_UNSUPPORTED.has("petit"),
				gameParam: game.getGameParam(),
				link: game.getRedemptionLink(),
				region,
				result
			};
		})()
	`, context);
	assert.equal(res.unsupported, false);
	assert.equal(res.gameParam, "petitplanet");
	assert.equal(res.link, "https://planet.hoyoverse.com/en-us/redeem");
	assert.equal(res.region, "EU");
	assert.equal(res.result.success, true);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, "https://hyg-sdk-os.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk");
	assert.equal(requests[0].options.method, "POST");
	assert.equal(requests[0].options.headers.Origin, "https://planet.hoyoverse.com");
	const payload = JSON.parse(requests[0].options.payload);
	assert.equal(payload.game_biz, "hyg_global");
	assert.equal(payload.region, "prod_official_eu");
	assert.equal(payload.uid, "90001");
	assert.equal(payload.cdkey, "PTPL1204");
	assert.equal(payload.device_uuid, "test-uuid");
});

test("petit: login resolves character uid/region from game card or role fallback and disables redeem without character", async () => {
	const HoyoLab = require("../hoyolab-modules/template.js");
	const PetitPlanet = require("../hoyolab-modules/petit/index.js");
	const originalApp = globalThis.app;
	const originalList = HoyoLab.list.slice();
	const cookie = "ltoken_v2=tok; ltuid_v2=111; ltmid_v2=mid; cookie_token_v2=ctok; account_id_v2=111; account_mid_v2=mid";
	try {
		HoyoLab.list = [];
		globalThis.app = {
			Config: { get: () => "en-us" },
			Error,
			Logger: { info () {}, warn () {}, log () {} },
			HoyoLab,
			Got: async (_name, opts) => {
				if (opts.url.includes("getGameRecordCard")) {
					return { statusCode: 200, body: { retcode: 0, data: { list: []} } };
				}
				return {
					statusCode: 200,
					body: {
						retcode: 0,
						data: {
							list: [{ game_uid: "90002", nickname: "Stella", region: "prod_official_eu", level: 12 }]
						}
					}
				};
			}
		};

		const withRole = new PetitPlanet({ id: 6, data: [{ cookie, redeemCode: true }]});
		await withRole.login();
		assert.equal(withRole.accounts.length, 1);
		assert.equal(withRole.accounts[0].uid, "90002");
		assert.equal(withRole.accounts[0].region, "prod_official_eu");
		assert.equal(withRole.accounts[0].nickname, "Stella");
		assert.equal(withRole.accounts[0].redeemCode, true);

		globalThis.app.Got = async () => ({ statusCode: 200, body: { retcode: 0, data: { list: []} } });
		const withoutRole = new PetitPlanet({ id: 7, data: [{ cookie, redeemCode: true }]});
		await withoutRole.login();
		assert.equal(withoutRole.accounts[0].uid, "111");
		assert.equal(withoutRole.accounts[0].region, "Global");
		assert.equal(withoutRole.accounts[0].redeemCode, false);
		assert.equal(withoutRole.accounts[0].redeemTargets, null);

		let roleFetches = 0;
		globalThis.app.Got = async (_name, opts) => {
			if (opts.url.includes("getGameRecordCard")) {
				return { statusCode: 200, body: { retcode: 0, data: { list: []} } };
			}
			roleFetches++;
			return {
				statusCode: 200,
				body: {
					retcode: 0,
					data: {
						list: [
							{ game_uid: "90001", nickname: "USChar", region: "prod_official_us", level: 5 },
							{ game_uid: "90002", nickname: "EUChar", region: "prod_official_eu", level: 12 }
						]
					}
				}
			};
		};
		const multiRegion = new PetitPlanet({
			id: 8,
			data: [{
				cookie,
				redeemCode: true,
				mainRegion: "prod_official_eu",
				redeemRegions: ["prod_official_us", "prod_official_asia"]
			}]
		});
		await multiRegion.login();
		assert.equal(roleFetches, 1);
		assert.deepEqual(
			multiRegion.accounts[0].redeemTargets.map(t => [t.uid, t.region]),
			[["90002", "prod_official_eu"], ["90001", "prod_official_us"]]
		);
	}
	finally {
		HoyoLab.list = originalList;
		if (originalApp === undefined) {
			delete globalThis.app;
		}
		else {
			globalThis.app = originalApp;
		}
	}
});

test("petit: redeemRegions redeems public codes once per selected server, main server first", async () => {
	const h = harness(new Map([["petit-code", ["OLD"]]]));
	h.state.accounts = [{
		...account,
		platform: "petit",
		uid: "90001",
		region: "prod_official_us",
		redeemTargets: [
			{ uid: "90002", region: "prod_official_eu" },
			{ uid: "90001", region: "prod_official_us" }
		]
	}];
	const cron = h.load("crons/code-redeem/utils.js");
	const result = await cron.checkAndRedeem({ petit: [{ code: "PTPL1204" }]});
	assert.deepEqual(
		h.calls.map(call => [call.json.uid, call.json.region]),
		[["90002", "prod_official_eu"], ["90001", "prod_official_us"]]
	);
	assert.equal(result.success.length, 2);
	await cron.checkAndRedeem({ petit: [{ code: "PTPL1204" }]});
	assert.equal(h.calls.length, 2);
});

test("petit: single-use reward codes go to the main server", async () => {
	const h = harness();
	const RewardCode = h.load("hoyolab-modules/petit/redeem-code.js");
	const rewardCodes = new RewardCode({ config: { url: { redemption: "https://example.test/redeem" } } });
	await rewardCodes.redeemCode({
		...account,
		redeemTargets: [
			{ uid: "90002", region: "prod_official_eu" },
			{ uid: "90001", region: "prod_official_us" }
		]
	}, "SINGLEUSE");
	assert.deepEqual(h.calls.map(call => [call.json.uid, call.json.region]), [["90002", "prod_official_eu"]]);
});
