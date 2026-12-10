const GAME_ID = /^[a-f0-9]{8,32}$/;

const validGameId = (id) => typeof id === "string" && GAME_ID.test(id);

module.exports = { validGameId };
