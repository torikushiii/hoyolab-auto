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
// (github.com/torikushiii/hoyoverse-api) instead of api.ennead.cc. A list is tried
// in order, moving to the next base URL when one fails.
const getApiBases = () => {
	const configured = app.Config.get("codeApi");
	const bases = [configured].flat().filter((i) => typeof i === "string" && i.trim());

	return (bases.length ? bases : [DEFAULT_API_BASE]).map((i) => i.trim().replace(/\/+$/, ""));
};

const fetchApiCodes = async (slug, logName, source) => {
	for (const base of getApiBases()) {
		let res;
		try {
			res = await app.Got("API", {
				url: `${base}/${slug}/codes`,
				responseType: "json",
				throwHttpErrors: false,
				headers: {
					"User-Agent": getVersion()
				}
			});
		}
		catch (e) {
			app.Logger.debug(logName, { base, message: e.message });
			continue;
		}

		if (res.statusCode !== 200) {
			app.Logger.debug(logName, { base, statusCode: res.statusCode });
			continue;
		}

		const codes = res.body?.active;
		if (!Array.isArray(codes)) {
			app.Logger.debug(logName, {
				base,
				message: t("API returned malformed data")
			});
			continue;
		}

		return codes.map((i) => ({
			code: i.code,
			rewards: i.rewards,
			source
		}));
	}

	return [];
};

module.exports = { fetchApiCodes, DEFAULT_API_BASE };
