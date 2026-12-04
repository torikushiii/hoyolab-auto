const { fetchApiCodes } = require("./api.js");

const fetchData = () => fetchApiCodes("honkai", "HonkaiAPI", "honkai-api");

module.exports = {
	fetchData
};
