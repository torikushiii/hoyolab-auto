const assert = require("node:assert/strict");
const { test, afterEach } = require("node:test");

const { fetchApiCodes, DEFAULT_API_BASES } = require("../crons/code-redeem/api.js");

afterEach(() => {
	delete globalThis.app;
});

const mockApp = (bases, responses) => {
	const calls = [];
	globalThis.app = {
		Config: { get: (key) => (key === "codeApiBases" ? bases : undefined) },
		Logger: { debug: () => {} },
		Got: async (name, options) => {
			calls.push(options.url);
			const response = responses[options.url];
			if (response instanceof Error) {
				throw response;
			}
			return response ?? { statusCode: 404, body: {} };
		}
	};
	return calls;
};

test("falls back to the next API when the first is down", async () => {
	const calls = mockApp(["https://a.test/mihoyo/", "https://b.test/hoyolab"], {
		"https://a.test/mihoyo/genshin/codes": new Error("ECONNREFUSED"),
		"https://b.test/hoyolab/genshin/codes": {
			statusCode: 200,
			body: { active: [{ code: "ABC", rewards: ["Primogem x60"]}]}
		}
	});

	const codes = await fetchApiCodes("genshin", "GenshinAPI", "genshin-api");

	assert.deepEqual(calls, ["https://a.test/mihoyo/genshin/codes", "https://b.test/hoyolab/genshin/codes"]);
	assert.deepEqual(codes, [{ code: "ABC", rewards: ["Primogem x60"], source: "genshin-api" }]);
});

test("uses the first API that answers and skips malformed data", async () => {
	const calls = mockApp(undefined, {
		[`${DEFAULT_API_BASES[0]}/zenless/codes`]: { statusCode: 200, body: { active: [{ code: "ZZZ", rewards: []}]} }
	});

	const codes = await fetchApiCodes("zenless", "ZenlessAPI", "zenless-api");

	assert.equal(calls.length, 1);
	assert.equal(codes[0].code, "ZZZ");

	mockApp(["https://a.test/mihoyo"], { "https://a.test/mihoyo/zenless/codes": { statusCode: 200, body: { active: null } } });
	assert.deepEqual(await fetchApiCodes("zenless", "ZenlessAPI", "zenless-api"), []);
});
