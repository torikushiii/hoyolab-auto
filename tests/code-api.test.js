const assert = require("node:assert/strict");
const { test, afterEach } = require("node:test");

const { fetchApiCodes, DEFAULT_API_BASE } = require("../crons/code-redeem/api.js");

afterEach(() => {
	delete globalThis.app;
});

const mockApp = (codeApi, response) => {
	const calls = [];
	globalThis.app = {
		Config: { get: (key) => (key === "codeApi" ? codeApi : undefined) },
		Logger: { debug: () => {} },
		Got: async (name, options) => {
			calls.push(options.url);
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

test("returns no codes on an error status or malformed data", async () => {
	mockApp(undefined, { statusCode: 503, body: {} });
	assert.deepEqual(await fetchApiCodes("starrail", "StarRailAPI", "starrail-api"), []);

	mockApp(undefined, { statusCode: 200, body: { active: null } });
	assert.deepEqual(await fetchApiCodes("starrail", "StarRailAPI", "starrail-api"), []);
});
