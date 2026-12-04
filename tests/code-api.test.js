const assert = require("node:assert/strict");
const { test, afterEach } = require("node:test");

const { fetchApiCodes, DEFAULT_API_BASE } = require("../crons/code-redeem/api.js");

afterEach(() => {
	delete globalThis.app;
});

const mockApp = (codeApi, ...responses) => {
	const calls = [];
	globalThis.app = {
		Config: { get: (key) => (key === "codeApi" ? codeApi : undefined) },
		Logger: { debug: () => {} },
		Got: async (name, options) => {
			calls.push(options.url);
			const response = responses[Math.min(calls.length, responses.length) - 1];
			if (response instanceof Error) {
				throw response;
			}
			return response;
		}
	};
	return calls;
};

test("uses api.ennead.cc when codeApi is not set", async () => {
	const calls = mockApp(undefined, { statusCode: 200, body: { active: [{ code: "ABC", rewards: ["Primogem x60"]}]} });

	const codes = await fetchApiCodes("genshin", "GenshinAPI", "genshin-api");

	assert.deepEqual(calls, [`${DEFAULT_API_BASE}/genshin/codes`]);
	assert.deepEqual(codes, [{ code: "ABC", rewards: ["Primogem x60"], source: "genshin-api" }]);
});

test("uses the configured codeApi, ignoring a trailing slash", async () => {
	const calls = mockApp("https://codes.example.com/mihoyo/", { statusCode: 200, body: { active: []} });

	await fetchApiCodes("zenless", "ZenlessAPI", "zenless-api");

	assert.deepEqual(calls, ["https://codes.example.com/mihoyo/zenless/codes"]);
});

test("tries a codeApi list in order until one answers", async () => {
	const calls = mockApp(
		["https://mine.example.com/hoyolab", "https://api.ennead.cc/mihoyo/"],
		new Error("ECONNREFUSED"),
		{ statusCode: 200, body: { active: [{ code: "XYZ", rewards: []}]} }
	);

	const codes = await fetchApiCodes("petitplanet", "PetitAPI", "petit-api");

	assert.deepEqual(calls, [
		"https://mine.example.com/hoyolab/petitplanet/codes",
		"https://api.ennead.cc/mihoyo/petitplanet/codes"
	]);
	assert.deepEqual(codes, [{ code: "XYZ", rewards: [], source: "petit-api" }]);
});

test("returns no codes on an error status or malformed data", async () => {
	mockApp(undefined, { statusCode: 503, body: {} });
	assert.deepEqual(await fetchApiCodes("starrail", "StarRailAPI", "starrail-api"), []);

	mockApp(undefined, { statusCode: 200, body: { active: null } });
	assert.deepEqual(await fetchApiCodes("starrail", "StarRailAPI", "starrail-api"), []);
});
