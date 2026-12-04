const { t } = require("../../localization/index.js");

// hoyoverse-api instances, tried in order: the first one that answers with a
// code list wins, so codes keep coming when the main API is down.
// Override with `codeApiBases` in config.json5.
const DEFAULT_API_BASES = [
	"https://api.ennead.cc/mihoyo",
	"https://api.satrawi.com/hoyolab"
];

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

const fetchApiCodes = async (slug, logName, source) => {
	const bases = app.Config.get("codeApiBases") ?? DEFAULT_API_BASES;

	for (const base of bases) {
		const url = `${base.replace(/\/+$/, "")}/${slug}/codes`;

		let res;
		try {
			res = await app.Got("API", {
				url,
				responseType: "json",
				throwHttpErrors: false,
				headers: {
					"User-Agent": getVersion()
				}
			});
		}
		catch (e) {
			app.Logger.debug(logName, { url, message: e.message });
			continue;
		}

		if (res.statusCode !== 200) {
			app.Logger.debug(logName, { url, statusCode: res.statusCode });
			continue;
		}

		const codes = res.body?.active;
		if (!Array.isArray(codes)) {
			app.Logger.debug(logName, {
				url,
				message: t("API returned malformed data"),
				body: res.body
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

module.exports = { fetchApiCodes, DEFAULT_API_BASES };
