"use strict";

const { io } = require("socket.io-client");
const { randomUUID } = require("node:crypto");
const { performance } = require("node:perf_hooks");

const url = new URL(process.argv[2] || "http://localhost:3000");
const gameId = url.searchParams.get("game")?.trim().toUpperCase();
const count = Number(process.argv[3] ?? 100);
if (!["https:", "http:"].includes(url.protocol) || !/^[A-Z0-9]{5}$/.test(gameId || "") ||
    !Number.isInteger(count) || count < 1 || count > 100) {
    console.error('Usage: node load-test-lobby.js "https://host/?game=ABCDE" [1–100]');
    process.exit(1);
}

const players = [];
const scenes = new Map();
const responseTimes = [];
let connectErrors = 0;
let joinErrors = 0;
let disconnects = 0;
let finished = 0;
let stopped = false;

function percentile(values, ratio) {
    if (!values.length) return "—";
    const sorted = [...values].sort((a, b) => a - b);
    return Math.round(sorted[Math.ceil(sorted.length * ratio) - 1]) + " ms";
}

function report() {
    const online = players.filter(p => p.joined && p.socket.connected).length;
    console.log("Online " + online + "/" + count + " | finished " + finished +
        " | connection errors " + connectErrors + " | join errors " + joinErrors +
        " | disconnects " + disconnects + " | answer RTT p95 " + percentile(responseTimes, 0.95));
}

function stop(code) {
    if (stopped) return;
    stopped = true;
    clearInterval(progress);
    clearTimeout(deadline);
    report();
    console.table([...scenes].map(([scene, stats]) => ({ scene, ...stats })));
    for (const player of players) {
        clearTimeout(player.action);
        player.socket.disconnect();
    }
    process.exitCode = code;
}

function schedulePhase(player, payload) {
    clearTimeout(player.action);
    player.phase = payload;
    const { scene, timer } = payload;
    if (!scene || !timer?.endsAt) return;
    const remaining = timer.endsAt - (timer.serverNow ?? Date.now());
    if (remaining < 1000) return;
    const delay = 1500 + Math.random() * 2500;
    const send = (event, data, wait = delay) => {
        if (wait >= remaining) return;
        player.action = setTimeout(() => {
            if (!player.socket.connected) return;
            player.sentAt = performance.now();
            scenes.get(scene.id).sent++;
            player.socket.emit(event, data);
        }, wait);
    };
    if (scene.novelVoting) {
        const suspect = scene.suspects[player.index % scene.suspects.length];
        send("snitch:answer", { suspectId: suspect.id });
        return;
    }
    switch (scene.type) {
        case "visual_novel": {
            const reading = scene.screen.beats.reduce((total, beat) =>
                total + Math.max(3000, Math.ceil(beat.text.length * 1000 / 16) + 500), 5000);
            send("novel:finished", { sceneId: scene.id, endsAt: timer.endsAt }, reading);
            break;
        }
        case "snitch_flight":
            send("snitch:flight_click");
            break;
        case "garland_fire":
            send("garland:answer", { answerId: scene.options[player.index % scene.options.length].id });
            break;
        case "cloak_search":
            send("cloak:answer", { zone: player.index % 4 });
            break;
        case "potion_recipe":
            send("potion:answer", { ingredientIds: scene.ingredients.slice(0, 6).map(item => item.id) },
                Math.max(0, remaining - (scene.duration - scene.memorizeSeconds) * 1000) + delay);
            break;
        case "potion_negative_test":
            send("potion-negative:answer", { optionIds: scene.options.slice(0, 2).map(item => item.id) });
            break;
        case "tree_spell":
            send("tree:submit", { phrase: "ПРОБНОЕ ЗАКЛИНАНИЕ" });
            break;
    }
}

function receivePhase(player, payload) {
    const id = payload.scene?.id;
    if (!id) return;
    const stats = scenes.get(id) ?? { received: 0, sent: 0, replies: 0 };
    if (!scenes.has(id)) console.log("Scene: " + id);
    scenes.set(id, stats);
    stats.received++;
    player.sentAt = null;
    schedulePhase(player, payload);
}

function startPlayer(index) {
    const socket = io(url.origin, { forceNew: true, reconnection: true, reconnectionAttempts: 3, timeout: 8000 });
    const playerId = randomUUID();
    const player = { socket, index, joined: false, finished: false, phase: null };
    players.push(player);

    socket.on("connect", () => socket.emit("player:join_game", {
        gameId, playerId, nickname: "Тест " + String(index + 1).padStart(3, "0")
    }));
    socket.on("player:joined", () => {
        player.joined = true;
        if (players.length === count && players.every(p => p.joined && p.socket.connected)) report();
    });
    socket.on("player:join_error", ({ message } = {}) => {
        joinErrors++;
        if (joinErrors === 1) console.error("Join error: " + message);
        stop(1);
    });
    socket.on("connect_error", error => {
        if (++connectErrors === 1) console.error("Connection error: " + error.message);
    });
    socket.on("disconnect", () => {
        if (!stopped) disconnects++;
        clearTimeout(player.action);
    });
    socket.on("game:started", payload => receivePhase(player, payload));
    socket.on("player:restore_state", payload => {
        if (payload.status === "playing") receivePhase(player, payload);
    });
    socket.on("game:paused", () => clearTimeout(player.action));
    socket.on("game:resumed", ({ timer }) => {
        if (player.phase) schedulePhase(player, { ...player.phase, timer });
    });
    for (const event of ["snitch:answer_saved", "snitch:flight_result", "garland:answer_result",
        "cloak:answer_result", "potion:answer_result", "potion-negative:answer_result", "tree:submit_result"]) {
        socket.on(event, () => {
            if (player.sentAt == null || !player.phase) return;
            responseTimes.push(performance.now() - player.sentAt);
            player.sentAt = null;
            scenes.get(player.phase.scene.id).replies++;
        });
    }
    socket.on("game:finished", () => {
        clearTimeout(player.action);
        if (!player.finished) {
            player.finished = true;
            if (++finished === count) stop(0);
        }
    });
}

const progress = setInterval(report, 15000);
const deadline = setTimeout(() => stop(1), 45 * 60 * 1000);
process.on("SIGINT", () => stop(0));
console.log("Lobby " + gameId + " | " + count + " players | start the game from the admin panel after they join.");
(async () => {
    for (let index = 0; index < count && !stopped; index++) {
        startPlayer(index);
        await new Promise(resolve => setTimeout(resolve, 40));
    }
})();
