const { t } = require("../../localization/index.js");

const NO_CHARACTER_RETCODE = -10002;

module.exports = class CheckIn {
	/** @type {import("../template")} */
	#instance;
	#logo;
	#color;

	constructor (instance, options = {}) {
		this.#instance = instance;
		this.#logo = options.logo;
		this.#color = options.color;
	}

	async checkAndExecute () {
		const accounts = this.#instance.accounts;
		if (accounts.length === 0) {
			app.Logger.warn(this.#instance.fullName, t("No active accounts found for Petit Planet"));
			return [];
		}

		const results = [];
		for (const account of accounts) {
			const info = await this.#request(account.cookie, "info");
			if (!info.success) {
				results.push(this.#failure(account, info.reason));
				continue;
			}

			const home = await this.#request(account.cookie, "home");
			if (!home.success) {
				results.push(this.#failure(account, home.reason));
				continue;
			}

			const total = info.data.total_sign_day;
			const isSigned = info.data.is_sign;
			const awards = home.data.awards ?? [];
			const award = awards[isSigned ? Math.max(total - 1, 0) : total];
			if (!award) {
				results.push(this.#failure(account, t("No awards data available (?)")));
				continue;
			}

			const awardObject = {
				name: award.name,
				count: award.cnt,
				icon: award.icon
			};

			if (isSigned) {
				app.Logger.info(`${this.#instance.fullName}:CheckIn`, t `Already signed in today`);
				results.push(this.#success(account, total, this.#instance.config.signedMessage, awardObject));
				continue;
			}

			const sign = await this.#request(account.cookie, "sign");
			if (sign.retcode === NO_CHARACTER_RETCODE) {
				app.Logger.warn(`${this.#instance.fullName}:CheckIn`, t `No Petit Planet character found for account ${account.uid}, create one in-game first`);
				continue;
			}
			if (!sign.success) {
				results.push(this.#failure(account, sign.reason));
				continue;
			}

			const signData = sign.data ?? {};
			if (signData.is_risk || (signData.risk_code && signData.risk_code !== 0)) {
				app.Logger.log(this.#instance.fullName, {
					message: t("Failed to sign in"),
					args: { body: signData }
				});

				results.push(this.#failure(account, t("Captcha required, please sign in manually")));
				continue;
			}

			app.Logger.info(`${this.#instance.fullName}:CheckIn`, t `Today's Reward: ${awardObject.name} x${awardObject.count}`);
			results.push(this.#success(account, total + 1, this.#instance.config.successMessage, awardObject));
		}

		return results;
	}

	#assets () {
		return {
			...this.#instance.config.assets,
			logo: this.#logo,
			color: this.#color
		};
	}

	#success (account, total, result, award) {
		return {
			uid: account.uid,
			platform: this.#instance.name,
			rank: account.level,
			username: account.nickname,
			region: (!account.region || account.region === "Global") ? "Global" : app.HoyoLab.getRegion(account.region),
			total,
			result,
			assets: this.#assets(),
			award
		};
	}

	#failure (account, reason) {
		return {
			failed: true,
			uid: account.uid,
			platform: this.#instance.name,
			rank: account.level,
			username: account.nickname,
			region: (!account.region || account.region === "Global") ? "Global" : app.HoyoLab.getRegion(account.region),
			result: reason ?? t("Unknown error"),
			assets: this.#assets()
		};
	}

	async #request (cookieData, type) {
		const { config } = this.#instance;
		const isSign = type === "sign";
		const lang = app.Config.get("language") || "en-us";

		const res = await app.Got("HoYoLab", {
			url: config.url[type],
			method: isSign ? "POST" : "GET",
			responseType: "json",
			throwHttpErrors: false,
			searchParams: isSign ? { lang } : { lang, act_id: config.ACT_ID },
			...(isSign && { json: { act_id: config.ACT_ID } }),
			headers: {
				Cookie: cookieData,
				Origin: "https://act.hoyolab.com",
				"x-rpc-signgame": config.SIGN_GAME
			}
		});

		if (res.statusCode !== 200) {
			app.Logger.log(this.#instance.fullName, {
				message: t `Petit Planet ${type} request failed`,
				args: {
					status: res.statusCode,
					body: res.body
				}
			});

			return {
				success: false,
				reason: `HTTP ${res.statusCode}`
			};
		}
		if (res.body?.retcode === NO_CHARACTER_RETCODE) {
			return {
				success: false,
				retcode: res.body.retcode,
				reason: res.body.message
			};
		}
		if (res.body?.retcode !== 0) {
			app.Logger.log(this.#instance.fullName, {
				message: t `Petit Planet ${type} request returned non-zero retcode`,
				args: {
					status: res.body?.retcode,
					body: res.body
				}
			});

			return {
				success: false,
				reason: res.body?.message || `retcode ${res.body?.retcode}`
			};
		}

		return {
			success: true,
			data: res.body.data
		};
	}
};
