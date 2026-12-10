const { t } = require("../../localization/index.js");

const CheckIn = require("./check-in.js");
const RedeemCode = require("./redeem-code.js");

const DEFAULT_LOGO = "https://hyl-static-res-prod.hoyolab.com/communityweb/business/nxx_hoyoverse.png";

const DEFAULT_CONSTANTS = {
	ACT_ID: "e202611201450041",
	SIGN_GAME: "hyg",
	successMessage: t("Successfully signed in"),
	signedMessage: t("Already signed in today"),
	assets: {
		author: "Petit Planet",
		game: "Petit Planet"
	},
	url: {
		info: "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/info",
		home: "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/home",
		sign: "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/sign",
		redemption: "https://hyg-sdk-os.hoyoverse.com/common/apicdkey/api/webExchangeCdkeyRisk",
		roles: "https://api-account-os.hoyoverse.com/account/binding/api/getUserGameRolesByLtoken"
	}
};

module.exports = class PetitPlanet extends require("../template.js") {
	#logo;
	#color;

	constructor (config) {
		super("petit", config, {
			gameId: 10,
			config: DEFAULT_CONSTANTS
		});

		if (!this.id) {
			throw new app.Error({
				message: t("No HoyoLab ID provided for PetitPlanet controller")
			});
		}
		if (this.data.length === 0) {
			throw new app.Error({
				message: t("No PetitPlanet accounts provided")
			});
		}
	}

	async #getGameCard (account) {
		const res = await app.Got("HoYoLab", {
			url: "https://bbs-api-os.hoyolab.com/game_record/card/wapi/getGameRecordCard",
			responseType: "json",
			throwHttpErrors: false,
			searchParams: {
				uid: account.ltuid
			},
			headers: {
				Cookie: account.cookie
			}
		});

		if (res.statusCode !== 200 || res.body?.retcode !== 0 || !Array.isArray(res.body?.data?.list)) {
			app.Logger.warn(this.fullName, t `Could not load the game record card for account ${account.ltuid}, using the default logo`);
			return null;
		}

		return res.body.data.list.find(i => i.game_id === this.gameId) ?? null;
	}

	async #getGameRoles (account) {
		let res;
		try {
			res = await app.Got("HoYoLab", {
				url: this.config.url.roles,
				responseType: "json",
				throwHttpErrors: false,
				searchParams: {
					game_biz: "hyg_global"
				},
				headers: {
					Cookie: account.cookie
				}
			});
		}
		catch (e) {
			res = { error: e.message };
		}

		const { body, statusCode, error } = res;
		const roles = body?.data?.list;
		if (statusCode !== 200 || body?.retcode !== 0 || !Array.isArray(roles)) {
			return {
				roles: null,
				statusCode,
				retcode: body?.retcode,
				message: body?.message ?? error
			};
		}

		return { roles };
	}

	async #getRedeemTargets (account, defaultRole, prefetchedRoles = null) {
		const mainRegion = account.mainRegion ?? "default";
		const regions = account.redeemRegions ?? [];
		if (!defaultRole || (mainRegion === "default" && regions.length === 0)) {
			return null;
		}

		const roleResult = prefetchedRoles ?? await this.#getGameRoles(account);
		const roles = roleResult.roles;
		if (!Array.isArray(roles)) {
			app.Logger.warn(this.fullName, {
				message: t `Could not fetch Petit Planet characters for redeemRegions, redeeming codes on (${defaultRole.uid}) only`,
				args: {
					statusCode: roleResult.statusCode,
					retcode: roleResult.retcode,
					message: roleResult.message
				}
			});
			return null;
		}

		const toTarget = role => ({
			uid: role.game_uid,
			nickname: role.nickname ?? "",
			region: role.region,
			level: role.level ?? ""
		});

		let main = defaultRole;
		if (mainRegion !== "default") {
			const role = roles.find(i => i.region === mainRegion);
			if (role) {
				main = toTarget(role);
			}
			else {
				app.Logger.warn(this.fullName, t `No Petit Planet character found on ${mainRegion}, using (${defaultRole.uid}) as main redemption server`);
			}
		}

		const targets = [main];
		for (const region of new Set(regions)) {
			if (region === main.region) {
				continue;
			}

			const role = roles.find(i => i.region === region);
			if (!role) {
				app.Logger.warn(this.fullName, t `No Petit Planet character found on ${region} for (${defaultRole.uid}), skipping it for code redemption`);
				continue;
			}

			targets.push(toTarget(role));
		}

		return targets;
	}

	async login () {
		this.#logo = DEFAULT_LOGO;
		this.#color = 0xF4C85D;

		let accountList = 0;
		for (const account of this.data) {
			const card = await this.#getGameCard(account);
			if (card?.logo) {
				this.#logo = card.logo;
			}

			let role = card?.game_role_id && card?.region
				? {
					uid: card.game_role_id,
					nickname: card.nickname ?? "",
					region: card.region,
					level: card.level ?? ""
				}
				: null;

			let prefetchedRoles = null;
			if (!role) {
				prefetchedRoles = await this.#getGameRoles(account);
				const firstRole = prefetchedRoles.roles?.find(i => i?.game_uid && i?.region);
				if (firstRole) {
					role = {
						uid: firstRole.game_uid,
						nickname: firstRole.nickname ?? "",
						region: firstRole.region,
						level: firstRole.level ?? ""
					};
				}
			}

			const hasCharacter = Boolean(role?.uid && role?.region);
			const region = hasCharacter ? role.region : "Global";
			const offset = hasCharacter ? app.HoyoLab.getRegion(region) : "GLOBAL";
			const redeemTargets = hasCharacter ? await this.#getRedeemTargets(account, role, prefetchedRoles) : null;

			if (!hasCharacter && account.redeemCode !== false) {
				app.Logger.warn(this.fullName, t `No Petit Planet character found for account ${account.ltuid}, code redemption will be disabled`);
			}

			this.accounts.push({
				platform: this.name,
				uid: hasCharacter ? role.uid : account.ltuid,
				nickname: role?.nickname ?? "",
				region,
				timezone: (offset === "TW/HK/MO") ? "SEA" : (offset === t("Unknown") ? "GLOBAL" : offset),
				level: role?.level ?? "",
				redeemCode: hasCharacter ? account.redeemCode : false,
				redeemCodeConfigured: hasCharacter ? account.redeemCodeConfigured : false,
				redeemTargets,
				cookie: account.cookie,
				game: {
					name: "Petit Planet",
					short: "PP"
				},
				discord: (account?.discord?.userId?.length === 0) ? null : account.discord ?? null,
				assets: {
					...this.config.assets,
					...this.config.url,
					logo: this.#logo,
					color: this.#color
				},
				allowedPlatforms: account.allowedPlatforms ?? null
			});

			accountList++;
			if (hasCharacter) {
				app.Logger.info(this.fullName, t `Logged into (${role.uid}) ${role.nickname} (${offset})`);
			}
			else {
				app.Logger.info(this.fullName, t `Logged into account ${accountList} [${account.ltuid}] (Petit Planet)`);
			}
		}
	}

	get logo () { return this.#logo; }
	get color () { return this.#color; }

	async checkIn () {
		const ci = new CheckIn(this, {
			logo: this.#logo,
			color: this.#color
		});

		return await ci.checkAndExecute();
	}

	async redeemCode (accountData, code) {
		const rc = new RedeemCode(this);
		return await rc.redeemCode(accountData, code);
	}
};
