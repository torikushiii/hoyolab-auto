const { t } = require("../../localization/index.js");

const DEFAULT_API_BASE = "https://api.ennead.cc/mihoyo";

let version;
const getVersion = () => {
	if (typeof version === "undefined") {
		try {
			const { execSync } = require("child_process");
			const hash = execSync("git rev-parse --short HEAD").toString().trim();

			version = `HoyoLabAuto@${hash}`;
		}
		catch {
			version = "HoyoLabAuto";
		}
	}

	return version;
};

// `codeApi` in config.json5 points auto-redeem at a self-hosted hoyoverse-api
// (github.com/torikushiii/hoyoverse-api) instead of api.ennead.cc.
const getApiBase = () => (app.Config.get("codeApi") || DEFAULT_API_BASE).replace(/\/+$/, "");

const fetchApiCodes = async (slug, logName, source) => {
	const res = await app.Got("API", {
		url: `${getApiBase()}/${slug}/codes`,
		responseType: "json",
		throwHttpErrors: false,
		headers: {
			"User-Agent": getVersion()
		}
	});

	if (res.statusCode !== 200) {
		app.Logger.debug(logName, {
			statusCode: res.statusCode
		});

		return [];
	}

	const codes = res.body?.active;
	if (!Array.isArray(codes)) {
		app.Logger.debug(logName, {
			message: t("API returned malformed data"),
			body: res.body
		});

		return [];
	}

	return codes.map((i) => ({
		code: i.code,
		rewards: i.rewards,
		source
	}));
};

module.exports = { fetchApiCodes, DEFAULT_API_BASE };
