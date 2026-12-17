"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { beginRound, recordAnswer, rankPlayers } = require("./tournament-ranking");
const recipe = require("../scenes/potion-recipe");
const flight = require("../scenes/snitch-flight");
const cloak = require("../scenes/invisibility-cloak");

function round(players, scene) {
    beginRound(players, scene);
    return { currentScene: scene, sceneTimer: { endsAt: scene.duration * 1000 } };
}

test("points, then perfect rounds, then active time, then registration order", () => {
    const players = ["fixed", "slow", "fast", "tie", "points"].map(nickname => ({ nickname, score: 50 }));
    const game = round(players, cloak);
    players[4].score++;
    recordAnswer(game, players[0], false, 100);
    recordAnswer(game, players[0], true, 200);
    recordAnswer(game, players[1], true, 500);
    game.sceneTimer.endsAt += 10000;
    for (const p of players.slice(2, 4)) recordAnswer(game, p, true, 10300);
    const ranked = rankPlayers(players);
    assert.deepEqual(ranked.map(p => p.nickname), ["points", "fast", "tie", "slow", "fixed"]);
    assert.equal(ranked[1].answerTimeMs, 300);
    assert.equal(ranked[4].perfectRounds, 0);
});

test("partial selections, memorization, mistakes, missing answers and replay", () => {
    const players = [{score:0}, {score:0}, {score:0}];
    const game = round(players, recipe);
    recordAnswer(game, players[0], recipe.correctIds.slice(0, 2), 31000);
    recordAnswer(game, players[1], ["wrong"], 31000);
    for (const p of players.slice(0, 2)) recordAnswer(game, p, recipe.correctIds, 32000);
    assert.deepEqual(rankPlayers(players).map(p => [p.perfectRounds, p.answerTimeMs]), [[1,2000],[0,2000],[0,30000]]);
    round(players, recipe);
    assert.equal(rankPlayers(players)[0].perfectRounds, 0);
});

test("flight requires every window and no red clicks", () => {
    const players = [0,1,2].map(() => ({score:0, flightCaughtWindows:new Set()}));
    const game = round(players, flight);
    recordAnswer(game, players[1], -1, 200);
    flight.greenWindows.forEach((start, i) => {
        for (const p of players) {
            if (p === players[2] && !i) continue;
            p.flightCaughtWindows.add(i);
            recordAnswer(game, p, i, start * 1000 + 100);
        }
    });
    assert.deepEqual(rankPlayers(players).map(p => [p.perfectRounds, p.answerTimeMs]), [[1,600],[0,600],[0,1650]]);
});
