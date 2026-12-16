const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test, afterEach } = require("node:test");

const JSON5 = require("json5");

const Discord = require("../platforms/discord.js");
const Telegram = require("../platforms/telegram.js");
const { isAuthorizedUser, isAuthorizedTelegramUser, normalizeAllowedUserIds } = require("../platforms/authorize.js");
const AppError = require("../object/error.js");

const root = path.resolve(__dirname, "..");

let nextPlatformId = 9100;

afterEach(() => {
	delete globalThis.app;
});

const mockApp = (overrides = {}) => {
	globalThis.app = {
		Error: AppError,
		Command: {
			prefix: "!",
			is: (message) => typeof message === "string" && message.startsWith("!")
		},
		HoyoLab: {
			getActiveAccounts: () => [],
			getRegion: () => "EU",
			redeemCode: async () => ({ success: true })
		},
		Utils: { escapeCharacters: (value) => value },
		...overrides
	};
	return globalThis.app;
};

test("normalizeAllowedUserIds stringifies, trims, drops empties and dedupes", () => {
	assert.deepEqual(normalizeAllowedUserIds([" 111 ", 111, null, undefined, "", "222", "111"]), ["111", "222"]);
	assert.deepEqual(normalizeAllowedUserIds(undefined), []);
	assert.deepEqual(normalizeAllowedUserIds(null), []);
	assert.deepEqual(normalizeAllowedUserIds("111"), []);
	assert.deepEqual(normalizeAllowedUserIds(111), []);
});

test("discord predicate: empty allowlist allows anyone (documented back-compat)", () => {
	assert.equal(isAuthorizedUser("999", []), true);
	assert.equal(isAuthorizedUser("999"), true);
	assert.equal(isAuthorizedUser(null, []), true);
	assert.equal(Discord.isAuthorizedUser("999", []), true);
});

test("discord predicate: non-empty allowlist requires a listed id", () => {
	assert.equal(isAuthorizedUser("111", ["111"]), true);
	assert.equal(isAuthorizedUser(111, ["111"]), true);
	assert.equal(isAuthorizedUser("111", [111]), true);
	assert.equal(isAuthorizedUser(" 111 ", ["111"]), true);
	assert.equal(isAuthorizedUser("222", ["111"]), false);
	assert.equal(isAuthorizedUser(null, ["111"]), false);
	assert.equal(isAuthorizedUser(undefined, ["111"]), false);
	assert.equal(isAuthorizedUser("", ["111"]), false);
	assert.equal(Discord.isAuthorizedUser("222", ["111"]), false);
});

test("telegram predicate: non-empty allowlist requires a listed user in any chat", () => {
	assert.equal(isAuthorizedTelegramUser(111, [111], 999, 555), true);
	assert.equal(isAuthorizedTelegramUser("111", ["111"], 999, 999), true);
	assert.equal(isAuthorizedTelegramUser(222, [111], 999, 999), false);
	assert.equal(isAuthorizedTelegramUser(null, [111], 999, 999), false);
	assert.equal(Telegram.isAuthorizedUser(222, [111], 999, 999), false);
});

test("telegram predicate: empty allowlist falls back to the configured chatId", () => {
	assert.equal(isAuthorizedTelegramUser(222, [], 999, 999), true);
	assert.equal(isAuthorizedTelegramUser(222, [], "999", 999), true);
	assert.equal(isAuthorizedTelegramUser(111, [], 999, 555), false);
	assert.equal(isAuthorizedTelegramUser(222, [], 999), false);
	assert.equal(isAuthorizedTelegramUser(222, [], -456, -456), true);
	assert.equal(Telegram.isAuthorizedUser(222, [], 999, 555), false);
});

test("telegram predicate: empty allowlist without a configured chatId is unrestricted", () => {
	assert.equal(isAuthorizedTelegramUser(222, [], null, 555), true);
	assert.equal(isAuthorizedTelegramUser(222, [], 0, 555), true);
	assert.equal(isAuthorizedTelegramUser(222, [], "", 555), true);
});

test("default config declares empty allowedUserIds for discord and telegram", () => {
	const config = JSON5.parse(readFileSync(path.join(root, "default.config.json5"), "utf8"));
	const discord = config.platforms.find((platform) => platform.type === "discord");
	const telegram = config.platforms.find((platform) => platform.type === "telegram");

	assert.deepEqual(discord.allowedUserIds, []);
	assert.deepEqual(telegram.allowedUserIds, []);

	mockApp();
	const discordInstance = new Discord({ ...discord, id: nextPlatformId++ });
	const telegramInstance = makeTelegram(telegram);
	assert.deepEqual(discordInstance.allowedUserIds, []);
	assert.deepEqual(telegramInstance.allowedUserIds, []);
});

test("platform config rejects a non-array allowedUserIds instead of silently opening up", () => {
	mockApp();
	assert.throws(
		() => new Discord({ id: nextPlatformId++, botId: "123", token: "x", allowedUserIds: "111" }),
		/Invalid allowedUserIds/
	);
	assert.throws(
		() => makeTelegram({ allowedUserIds: 111 }),
		/Invalid allowedUserIds/
	);
});

test("platform config normalizes allowedUserIds entries to strings", () => {
	mockApp();
	const instance = new Discord({
		id: nextPlatformId++,
		botId: "123",
		token: "x",
		allowedUserIds: [" 111 ", 222, 222, ""]
	});
	assert.deepEqual(instance.allowedUserIds, ["111", "222"]);

	// The getter returns a copy, so callers cannot mutate the stored list.
	instance.allowedUserIds.push("333");
	assert.deepEqual(instance.allowedUserIds, ["111", "222"]);
});

const makeDiscord = (allowedUserIds) => {
	mockApp();
	const config = { id: nextPlatformId++, botId: "123", token: "x" };
	if (allowedUserIds !== undefined) {
		config.allowedUserIds = allowedUserIds;
	}
	const instance = new Discord(config);
	const handlers = {};
	const calls = [];
	instance.client = {
		on: (event, handler) => {
			handlers[event] = handler;
		}
	};
	instance.handleCommand = async (data) => {
		calls.push(data);
	};
	instance.initListeners();
	return { instance, handlers, calls };
};

const fakeMessage = (authorId) => ({
	content: "!checkin",
	cleanContent: "!checkin",
	embeds: [],
	channel: { type: 0, permissionsFor: () => undefined },
	author: { id: authorId }
});

const fakeInteraction = (userId) => ({
	isChatInputCommand: () => true,
	commandName: "checkin",
	options: { data: []},
	channel: { id: "channel" },
	user: { id: userId }
});

test("discord messageCreate ignores prefix commands from non-allowlisted users", async () => {
	const { handlers, calls } = makeDiscord(["111"]);

	await handlers.messageCreate(fakeMessage("222"));
	assert.equal(calls.length, 0);

	await handlers.messageCreate(fakeMessage("111"));
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "checkin");
});

test("discord messageCreate keeps back-compat when allowedUserIds is empty or unset", async () => {
	const empty = makeDiscord([]);
	await empty.handlers.messageCreate(fakeMessage("222"));
	assert.equal(empty.calls.length, 1);

	const unset = makeDiscord();
	await unset.handlers.messageCreate(fakeMessage("222"));
	assert.equal(unset.calls.length, 1);
});

test("discord interactionCreate ignores slash commands from non-allowlisted users", async () => {
	const { handlers, calls } = makeDiscord(["111"]);

	await handlers.interactionCreate(fakeInteraction("222"));
	assert.equal(calls.length, 0);

	await handlers.interactionCreate(fakeInteraction("111"));
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "checkin");

	await handlers.interactionCreate({ ...fakeInteraction(undefined), user: undefined });
	assert.equal(calls.length, 1);
});

function makeTelegram (overrides = {}) {
	const originalSetInterval = globalThis.setInterval;
	globalThis.setInterval = () => 0;
	try {
		return new Telegram({ id: nextPlatformId++, chatId: 999, token: "x", ...overrides });
	}
	finally {
		globalThis.setInterval = originalSetInterval;
	}
}

const makeTelegramWithMocks = (overrides = {}) => {
	mockApp();
	const instance = makeTelegram(overrides);
	const calls = [];
	const sent = [];
	instance.handleCommand = async (data) => {
		calls.push(data);
	};
	instance.send = async (message) => {
		sent.push(message);
	};
	return { instance, calls, sent };
};

const fakeTelegramMessage = (userId, chatId, text = "/stamina") => ({
	message: {
		text,
		chat: { id: chatId, title: null },
		from: { id: userId, first_name: "User" }
	}
});

test("telegram commands require a listed user when allowedUserIds is non-empty", async () => {
	const { instance, calls } = makeTelegramWithMocks({ allowedUserIds: [111]});

	await instance.processMessageUpdates([fakeTelegramMessage(222, 999)]);
	assert.equal(calls.length, 0);

	await instance.processMessageUpdates([fakeTelegramMessage(111, 555)]);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].command, "stamina");
});

test("telegram commands fall back to the configured chatId when allowedUserIds is empty", async () => {
	const { instance, calls } = makeTelegramWithMocks();

	await instance.processMessageUpdates([fakeTelegramMessage(222, 555)]);
	assert.equal(calls.length, 0);

	await instance.processMessageUpdates([fakeTelegramMessage(222, 999)]);
	assert.equal(calls.length, 1);
});

test("telegram rejects updates from unauthorized users before message listeners run", async () => {
	const { instance, calls } = makeTelegramWithMocks({ allowedUserIds: [111]});
	let heard = 0;
	instance.addMessageListener(async () => {
		heard++;
	});

	await instance.processMessageUpdates([fakeTelegramMessage(222, 999, "hello")]);
	assert.equal(calls.length, 0);
	assert.equal(heard, 0);

	await instance.processMessageUpdates([fakeTelegramMessage(111, 999, "hello")]);
	assert.equal(heard, 1);
});

test("telegram redeem callbacks from unauthorized users are ignored", async () => {
	const { instance, sent } = makeTelegramWithMocks({ allowedUserIds: [111]});
	let waited = 0;
	instance.waitForUserInput = async () => {
		waited++;
		return "CODE";
	};

	await instance.handleMessage({
		callback_query: {
			data: "redeem:gi:123",
			from: { id: 222 },
			message: { chat: { id: 999 } }
		}
	});
	assert.deepEqual(sent, []);
	assert.equal(waited, 0);
	assert.equal(instance.handlingCallbackQuery, false);
});

test("telegram redeem callbacks fall back to chatId when allowedUserIds is empty", async () => {
	const { instance, sent } = makeTelegramWithMocks();

	await instance.handleMessage({
		callback_query: {
			data: "redeem:gi:123",
			from: { id: 222 },
			message: { chat: { id: 555 } }
		}
	});
	assert.deepEqual(sent, []);

	await instance.handleMessage({
		callback_query: {
			data: "redeem:gi:123",
			from: { id: 222 }
		}
	});
	assert.deepEqual(sent, []);
});

test("telegram redeem callbacks from authorized users still redeem", async () => {
	const app = mockApp();
	const redeemed = [];
	app.HoyoLab.redeemCode = async (game, uid, code) => {
		redeemed.push([game, uid, code]);
		return { success: true };
	};
	const instance = makeTelegram({ allowedUserIds: [111]});
	const sent = [];
	instance.send = async (message) => {
		sent.push(message);
	};
	instance.waitForUserInput = async () => "CODE";

	await instance.handleMessage({
		callback_query: {
			data: "redeem:gi:123",
			from: { id: 111 },
			message: { chat: { id: 555 } }
		}
	});

	assert.deepEqual(redeemed, [["genshin", "123", "CODE"]]);
	assert.equal(sent.length, 2);
	assert.equal(instance.handlingCallbackQuery, false);
});
