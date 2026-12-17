"use strict";

// Each replay replaces the previous attempt for this scene.
function beginRound(players, scene) {
    const limit = scene.greenWindows
        ? scene.greenWindows.length * scene.greenDurationMs
        : (scene.duration - (scene.memorizeSeconds || 0)) * 1000;
    for (const player of players) {
        player.rounds ??= new Map();
        player.rounds.set(scene.id, { limit, time: limit, mistake: false, complete: false });
    }
}

function recordAnswer(game, player, answer, now = Date.now()) {
    const scene = game.currentScene;
    const round = player.rounds.get(scene.id);
    if (scene.greenWindows) {
        // A missed window costs its full duration. Red clicks spoil a perfect round.
        if (answer < 0) {
            round.mistake = true;
            return;
        }
        const elapsed = scene.duration * 1000 - (game.sceneTimer.endsAt - now);
        round.time -= scene.greenDurationMs - (elapsed - scene.greenWindows[answer] * 1000);
        round.complete = player.flightCaughtWindows.size === scene.greenWindows.length;
        return;
    }

    // Potion selections arrive after each click, including valid partial sets.
    const valid = Array.isArray(answer) ? answer.every(id => scene.correctIds.includes(id)) : answer;
    const complete = valid && (!Array.isArray(answer) || answer.length === scene.correctIds.length);
    round.mistake ||= !valid;
    if (!complete) round.time = round.limit;
    else if (!round.complete) {
        // Remaining time survives pauses and excludes the recipe memorization stage.
        round.time = Math.max(0, Math.min(round.limit, round.limit - (game.sceneTimer.endsAt - now)));
    }
    round.complete = complete;
}

function rankPlayers(players) {
    return Array.from(players, ({ nickname, house, score, rounds }) => {
        let perfectRounds = 0;
        let answerTimeMs = 0;
        for (const round of rounds?.values() ?? []) {
            if (round.complete && !round.mistake) perfectRounds++;
            answerTimeMs += round.time;
        }
        return { nickname, house, score, perfectRounds, answerTimeMs: Math.round(answerTimeMs) };
    }).sort((a, b) => b.score - a.score || b.perfectRounds - a.perfectRounds || a.answerTimeMs - b.answerTimeMs);
}

module.exports = { beginRound, recordAnswer, rankPlayers };
