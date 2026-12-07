const { t } = require("../../localization/index.js");

const crypto = require("node:crypto");
const redemptionRequest = require("../redemption-request.js");

module.exports = class RedeemCode {
	/** @type {import("../template")} */
	#instance;

	constructor (instance) {
		this.#instance = instance;
	}

	async redeemCode (accountData, code) {
		accountData = { ...accountData, ...accountData.redeemTargets?.[0] };
		const cookieData = app.HoyoLab.parseCookie(accountData.cookie, {
			whitelist: [
				"cookie_token_v2",
				"account_mid_v2",
				"account_id_v2",
				"cookie_token",
				"account_id"
			]
		});

		const res = await redemptionRequest({
			url: this.#instance.config.url.redemption,
			method: "POST",
			responseType: "json",
			throwHttpErrors: false,
			json: {
				t: Date.now(),
				lang: "en",
				game_biz: "hyg_global",
				uid: accountData.uid,
				region: accountData.region,
				cdkey: code,
				platform: "4",
				device_uuid: crypto.randomUUID()
			},
			headers: {
				Cookie: cookieData,
				Origin: "https://planet.hoyoverse.com",
				Referer: "https://planet.hoyoverse.com/"
			}
		}, { persist: true });

		if (res.statusCode !== 200) {
			app.Logger.log(`${this.#instance.fullName}:RedeemCode`, {
				message: t("Request threw non-200 status code"),
				args: {
					code,
					status: res.statusCode,
					body: res.body
				}
			});

			return {
				success: false
			};
		}
		if (res.body.retcode !== 0) {
			app.Logger.log(`${this.#instance.fullName}:RedeemCode`, {
				message: t("Failed to redeem code"),
				args: {
					cause: app.HoyoLab.errorMessage(this.#instance.name, res.body.retcode),
					code,
					status: res.body.retcode,
					body: res.body
				}
			});

			return {
				success: false,
				message: res.body.message
			};
		}
		if (res.body.data?.gee_test_param?.should_pop_verify) {
			const message = t("Captcha required, please redeem manually");
			app.Logger.log(`${this.#instance.fullName}:RedeemCode`, {
				message,
				args: {
					code,
					body: res.body
				}
			});

			return {
				success: false,
				message
			};
		}

		app.Logger.info(`${this.#instance.fullName}:RedeemCode`, t `(${accountData.uid}) ${accountData.nickname} redeemed code: ${code}`);

		return {
			success: true
		};
	}
};
