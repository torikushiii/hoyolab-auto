const { t } = require("../../localization/index.js");

const CheckIn = require("./check-in.js");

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
		sign: "https://sg-act-public-api.hoyolab.com/event/luna/hyg/os/sign"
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

	async login () {
		this.#logo = DEFAULT_LOGO;
		this.#color = 0xF4C85D;

		let accountList = 0;
		for (const account of this.data) {
			const card = await this.#getGameCard(account);
			if (card?.logo) {
				this.#logo = card.logo;
			}

			this.accounts.push({
				platform: this.name,
				uid: account.ltuid,
				nickname: card?.nickname ?? "",
				region: card?.region ? app.HoyoLab.getRegion(card.region) : "Global",
				timezone: "GLOBAL",
				level: "",
				cookie: account.cookie,
				game: {
					name: "Petit Planet",
					short: "PP"
				},
				assets: {
					...this.config.assets,
					...this.config.url,
					logo: this.#logo,
					color: this.#color
				},
				allowedPlatforms: account.allowedPlatforms ?? null
			});

			accountList++;
			app.Logger.info(this.fullName, t `Logged into account ${accountList} [${account.ltuid}] (Petit Planet)`);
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
};
