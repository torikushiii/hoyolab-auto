const { fetchApiCodes } = require("./api.js");

const fetchData = () => fetchApiCodes("themis", "TearsOfThemisAPI", "tot-api");

module.exports = {
	fetchData
};
