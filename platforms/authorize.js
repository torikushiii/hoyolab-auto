function normalizeAllowedUserIds (allowlist) {
	if (!Array.isArray(allowlist)) {
		return [];
	}

	const normalized = [];

	for (const entry of allowlist) {
		if (entry === null || entry === undefined) {
			continue;
		}

		const id = String(entry).trim();
		if (id.length > 0 && !normalized.includes(id)) {
			normalized.push(id);
		}
	}

	return normalized;
}

function isAuthorizedUser (id, allowlist) {
	const allowedUserIds = normalizeAllowedUserIds(allowlist);

	if (allowedUserIds.length === 0) {
		return true;
	}

	if (id === null || id === undefined) {
		return false;
	}

	const userId = String(id).trim();
	if (userId.length === 0) {
		return false;
	}

	return allowedUserIds.includes(userId);
}

function isAuthorizedTelegramUser (id, allowlist, chatId, contextChatId) {
	const allowedUserIds = normalizeAllowedUserIds(allowlist);

	if (allowedUserIds.length > 0) {
		return isAuthorizedUser(id, allowedUserIds);
	}

	if (chatId === null || chatId === undefined || chatId === 0 || chatId === "") {
		return true;
	}

	if (contextChatId === null || contextChatId === undefined) {
		return false;
	}

	return String(contextChatId).trim() === String(chatId).trim();
}

module.exports = {
	isAuthorizedTelegramUser,
	isAuthorizedUser,
	normalizeAllowedUserIds
};
