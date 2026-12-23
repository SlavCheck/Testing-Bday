const express = require("express");
const http = require("http");
const { randomBytes, timingSafeEqual } = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const io = new Server(server);

const introScene =
    require("./game/scenes/intro");
const snitchScene = require("./game/scenes/snitch-theft");
const snitchFlight = require("./game/scenes/snitch-flight");
const { beginRound, recordAnswer, rankPlayers } = require("./game/services/tournament-ranking");
const garlandFire = require("./game/scenes/garland-fire");
const invisibilityCloak = require("./game/scenes/invisibility-cloak");
const potionRecipe = require("./game/scenes/potion-recipe");
const potionNegativeTest = require("./game/scenes/potion-negative-test");
const treeSpell = require("./game/scenes/tree-spell");
const novelScript = require("./game/scenes/novel-script");
const novelAudioDurations = require("./game/scenes/novel-audio-durations.json");
// Screen 3 changes scene at the system failure. Other splits surround minigames.
const NOVEL_SPLITS = {3:7,7:2,9:4,11:3,13:1,15:1,17:5};
const FINALE_HOUSE_CRESTS = 9;
const FINALE_TREE_LIGHTS = 12;
const finaleBeats = novelScript[16].beats;
const treeHouseAnnouncements = {
    gryffindor: finaleBeats[5],
    ravenclaw: finaleBeats[6],
    hufflepuff: finaleBeats[7],
    slytherin: finaleBeats[8]
};
const omittedFinaleBeats = new Set([
    ...Object.values(treeHouseAnnouncements),
    finaleBeats[FINALE_HOUSE_CRESTS],
    finaleBeats[FINALE_TREE_LIGHTS]
]);

function dialoguePart(number, part = 0) {
    const screen = novelScript[number - 1];
    const bounds = [0, NOVEL_SPLITS[number], number === 17 ? FINALE_TREE_LIGHTS : undefined, screen.beats.length].filter(Number.isInteger);
    return {
        screen,
        beats: screen.beats.slice(bounds[part], bounds[part + 1])
            .map((beat, index) => omittedFinaleBeats.has(beat) ? null : { ...beat, sourceScreen: number, sourceIndex: index })
            .filter(Boolean)
    };
}

function dialogue(id, parts, details = {}) {
    const first = parts[0].screen;
    const beats = parts.flatMap(part => part.beats);
    const outroMs = details.finale ? details.finale.seconds * 1000 + details.finale.successMs : 3000;
    let elapsed = 0;
    const beatStartsMs = beats.map((beat, index) => {
        const start = elapsed;
        const reading = Math.max(2200, Math.ceil(beat.text.length * 1000 / 20) + 350);
        const voice = novelAudioDurations[beat.voice] ?? 0;
        const sound = novelAudioDurations[beat.sound] ?? 0;
        elapsed += Math.max(reading, voice, sound) + (index === beats.length - 1 ? outroMs : voice ? 1000 : 0);
        return start;
    });
    return {
        id,
        type: "visual_novel",
        title: details.title || first.title,
        duration: elapsed / 1000,
        beatStartsMs,
        screen: { ...first, ...details, beats }
    };
}

const story = [
    { title: "Открытие турнира", phases: [
        dialogue("novel-1", [dialoguePart(1), dialoguePart(3)])
    ] },
    { title: "Сбой системы", phases: [
        dialogue("novel-3-after", [dialoguePart(3, 1)], {
            title: "Сбой системы",
            backgroundFile: "backgrounds/hall_error_tech_new_year.png",
            entrySound: "/assets/sounds/bugwarts-system-failure.wav"
        })
    ] },
    { title: "Исчезновение Золотого снитча", phases: [
        dialogue("novel-4", [dialoguePart(4), dialoguePart(5)]),
        snitchScene,
        dialogue("novel-6", [dialoguePart(6)])
    ] },
    { title: "Поймай снитч!", phases: [
        dialogue("novel-7", [dialoguePart(7)]),
        snitchFlight,
        dialogue("novel-7-after", [dialoguePart(7, 1)], { title: "После ловли снитча" })
    ] },
    { title: "Новогодняя гирлянда", phases: [
        dialogue("novel-8", [dialoguePart(8), dialoguePart(9)]),
        garlandFire,
        dialogue("novel-9-after", [dialoguePart(9, 1), dialoguePart(10)], { title: "После испытания с гирляндой" })
    ] },
    { title: "Найди мантию-невидимку", phases: [
        dialogue("novel-11", [dialoguePart(11)], { title: "Перед поиском мантии" }),
        invisibilityCloak,
        dialogue("novel-11-after", [dialoguePart(11, 1)], { title: "После поиска мантии" })
    ] },
    { title: "Урок зельеварения", phases: [
        dialogue("novel-12", [dialoguePart(12), dialoguePart(13)]),
        potionRecipe,
        dialogue("novel-13-after", [dialoguePart(13, 1), dialoguePart(14), dialoguePart(15)], { title: "Зелье готово. Или нет?" }),
        potionNegativeTest,
        dialogue("novel-15-after", [dialoguePart(15, 1)], { title: "После негативных тестов" })
    ] },
    { title: "Восстановление праздничной магии", phases: [
        dialogue("novel-16", [dialoguePart(16), dialoguePart(17)]),
        treeSpell,
        dialogue("novel-17-after", [dialoguePart(17, 1)], {
            title: "Обратный отсчёт", finale: { seconds: 3, successMs: 2000 }
        })
    ] },
    { title: "Магия восстановлена", phases: [
        dialogue("novel-17-restored", [dialoguePart(17, 2)], {
            title: "Магия восстановлена",
            backgroundFile: "backgrounds/hall_tech_fixed_new_year.png",
            entrySound: "/assets/sounds/bugwarts-magic-restored.wav"
        })
    ] },
    { title: "Награждение победителей", phases: [dialogue("novel-18", [dialoguePart(18)])] }
];

const storyPhases = story.flatMap(({ title, phases }, index) => phases.map((phase, phaseIndex) => ({
    ...phase,
    storyScene: {
        number: index + 1,
        total: story.length,
        title,
        continues: phaseIndex + 1 < phases.length,
        final: index + 1 === story.length && phaseIndex + 1 === phases.length
    }
})));
const storyPhasesById = new Map(storyPhases.map(phase => [phase.id, phase]));
const storyNavigation = storyPhases.map(({ id, title, storyScene }) => ({ id, title, storyScene }));

const { HOUSES, assignNextHouse } = require("./game/services/houses");

const PORT = process.env.PORT || 3000;
const path = require("path");


// --------------------------------------------------
// STATIC FILES
// --------------------------------------------------

app.use(express.static("public"));


// --------------------------------------------------
// GAME STATE
// --------------------------------------------------

const games = new Map();


// --------------------------------------------------
// HELPERS
// --------------------------------------------------
const TREE_PLACEMENT_POINTS = [
    { submitter: 100, teammate: 50 },
    { submitter: 90, teammate: 40 },
    { submitter: 80, teammate: 30 },
    { submitter: 70, teammate: 25 }
];
const TREE_SPELLS = {
    gryffindor: "СМЕЛОСТЬ СПАСАЕТ НАШ НОВОГОДНИЙ РЕЛИЗ",
    ravenclaw: "ЗНАНИЯ ПОМОГАЮТ ИСПРАВИТЬ ЛЮБЫЕ ОШИБКИ",
    hufflepuff: "ВМЕСТЕ МЫ НАЙДЁМ ВСЕ БАГИ",
    slytherin: "ХИТРОСТЬ ПРЕВРАЩАЕТ БАГИ В ФИЧИ"
};
function selectionPoints(selectedIds, { correctIds, pointsPerCorrect, fullSelectionPoints }) {
    const correctCount = correctIds.filter(id => selectedIds.includes(id)).length;
    return correctCount === correctIds.length ? fullSelectionPoints : correctCount * pointsPerCorrect;
}

function normalizeSpell(text) {
    return String(text || "").normalize("NFC").trim().replace(/\s+/g, " ").toLocaleUpperCase("ru-RU");
}
function startTreeSpell(game, scene) {
    game.currentScene = scene;
    game.treeTeams = {};
    for (const [house, phrase] of Object.entries(TREE_SPELLS)) {
        const members = [...game.players.values()].filter(player => player.house === house);
        if (!members.length) continue;
        const words = phrase.split(" ").map((word, i) => ({ word, number: i + 1 }));
        for (let i = words.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [words[i], words[j]] = [words[j], words[i]];
        }
        const assignments = new Map(members.map((member, i) => [member.id, [words[i % words.length]]]));
        for (let i = members.length; i < words.length; i++) {
            assignments.get(members[i % members.length].id).push(words[i]);
        }
        game.treeTeams[house] = { phrase, assignments, solved: false };
    }
    startSceneTimer(game, scene.duration);
    io.to(`game_${game.id}`).emit("game:started", { scene, timer: game.sceneTimer });
    for (const player of game.players.values()) {
        if (player.socketId) io.to(player.socketId).emit("tree:role", treeRole(game, player));
    }
}
function treeRole(game, player) {
    const team = game.treeTeams?.[player.house];
    return {
        house: player.house,
        words: team?.assignments.get(player.id) ?? [],
        solvedHouses: Object.keys(game.treeTeams).filter(id => game.treeTeams[id].solved),
        wordCount: team?.phrase.split(" ").length ?? 0,
        solved: team?.solved ?? false
    };
}
function getTournamentResults(game) {
    const results = rankPlayers(game.players.values());
    return { results, houseScores: getHouseScores(game) };
}

function finishTreeGame(game) {
    game.status = "finished";
    if (game.sceneTimerTimeout) clearTimeout(game.sceneTimerTimeout);
    game.sceneTimerTimeout = null;
    game.sceneTimer = null;
    io.to("game_" + game.id).emit("game:finished", game.tournamentResults ?? getTournamentResults(game));
}
function publicGameScene(game) {
    const scene = game.currentScene;
    if (game.gameType === "classic") return scene;
    if (scene?.id === "novel-18") return { ...scene, tournamentResults: game.tournamentResults };
    if (scene?.id === "snitch-theft") return { ...scene, novelVoting: true, screen: novelScript[4] };
    if (scene?.id === "invisibility-cloak") {
        const { correctZone, ...safeScene } = scene;
        return safeScene;
    }
    if (scene?.id === "potion-recipe" || scene?.id === "potion-negative-test") {
        const { correctIds, ...safeScene } = scene;
        return safeScene;
    }
    return scene;
}

function startSceneTimer(game, duration) {

    if (!duration) {
        game.sceneTimer = null;
        game.sceneTimerTimeout = null;
        return;
    }

    // Отменяем предыдущий таймер
    if (game.sceneTimerTimeout) {
        clearTimeout(game.sceneTimerTimeout);
        game.sceneTimerTimeout = null;
    }

    const serverNow = Date.now();
    const endsAt = serverNow + duration * 1000;

    game.sceneTimer = {
        duration,
        endsAt,
        serverNow
    };

    io.to(`game_${game.id}`).emit("scene:timer", {
        duration,
        endsAt,
        serverNow
    });

    game.sceneTimerTimeout =
        setTimeout(() => {

            game.sceneTimerTimeout = null;

            // Если за это время игра была поставлена
            // на паузу — ничего не делаем
            if (game.status !== "playing") {
                return;
            }

            if (
                !game.currentScene ||
                !game.sceneTimer ||
                game.sceneTimer.endsAt !== endsAt
            ) {
                return;
            }

            console.log(
                `Таймер сцены "${game.currentScene.id}" закончился`
            );

            game.sceneTimer = null;

            // Если активно голосование,
            // его таймер сам завершит голосование.
            if (
                game.voting &&
                game.voting.active
            ) {
                return;
            }

            moveToNextScene(game);

        }, duration * 1000);
}

// ==================================================
// PAUSE GAME
// ==================================================

function pauseGame(game) {

    if (game.status !== "playing") {
        return false;
    }

    console.log(
        `Пауза игры ${game.id}`
    );

    // ------------------------------------------
    // Сохраняем оставшееся время таймера сцены
    // ------------------------------------------

    let sceneTimerRemaining = null;

    if (
        game.sceneTimer &&
        game.sceneTimer.endsAt
    ) {

        sceneTimerRemaining =
            Math.max(
                0,
                game.sceneTimer.endsAt - Date.now()
            );
    }

    // Теперь останавливаем таймер сцены
    if (game.sceneTimerTimeout) {

        clearTimeout(
            game.sceneTimerTimeout
        );

        game.sceneTimerTimeout = null;
    }

    // Сам активный таймер больше не нужен
    game.sceneTimer = null;


    // ------------------------------------------
    // Сохраняем оставшееся время голосования
    // ------------------------------------------

    let votingRemaining = null;

    if (
        game.voting &&
        game.voting.active &&
        game.voting.endsAt
    ) {

        votingRemaining =
            Math.max(
                0,
                game.voting.endsAt - Date.now()
            );
    }


    // ------------------------------------------
    // Останавливаем таймер голосования
    // ------------------------------------------

    if (game.votingTimeout) {

        clearTimeout(
            game.votingTimeout
        );

        game.votingTimeout = null;
    }


    // ------------------------------------------
    // Сохраняем оставшееся время transition
    // ------------------------------------------

    let transitionRemaining = null;

    if (
        game.transitionTimeout &&
        game.transitionEndsAt
    ) {

        transitionRemaining =
            Math.max(
                0,
                game.transitionEndsAt - Date.now()
            );

        clearTimeout(
            game.transitionTimeout
        );

        game.transitionTimeout = null;

        game.transitionEndsAt = null;
    }


    // ------------------------------------------
    // Сохраняем состояние паузы
    // ------------------------------------------

    game.pauseState = {

        sceneTimerRemaining,

        votingRemaining,

        transitionRemaining

    };


    // ------------------------------------------
    // Меняем статус
    // ------------------------------------------

    game.status = "paused";


    // ------------------------------------------
    // Сообщаем всем игрокам
    // ------------------------------------------

    io.to(
        `game_${game.id}`
    ).emit(
        "game:paused",
        {
            gameId: game.id,

            timerRemaining:
                sceneTimerRemaining
        }
    );


    console.log(
        `Игра ${game.id} поставлена на паузу. ` +
        `Осталось: ${
            sceneTimerRemaining !== null
                ? (sceneTimerRemaining / 1000).toFixed(2)
                : "нет таймера"
        } сек.`
    );

    return true;
}


// ==================================================
// RESUME GAME
// ==================================================

function resumeGame(game) {

    if (game.status !== "paused") {
        return false;
    }

    console.log(
        `Продолжаем игру ${game.id}`
    );

    const pauseState =
        game.pauseState || {};

    // ------------------------------------------
    // Возвращаем статус
    // ------------------------------------------

    game.status =
        "playing";


    // ------------------------------------------
    // Восстанавливаем таймер сцены
    // ------------------------------------------

    if (
        pauseState.sceneTimerRemaining !== null &&
        pauseState.sceneTimerRemaining !== undefined
    ) {

        if (
            pauseState.sceneTimerRemaining > 0
        ) {

            startSceneTimer(
                game,
                pauseState.sceneTimerRemaining / 1000
            );

        } else {

            game.sceneTimer = null;

        }

    }


    // ------------------------------------------
    // Восстанавливаем голосование
    // ------------------------------------------

    if (
        game.voting &&
        game.voting.active &&
        pauseState.votingRemaining !== null &&
        pauseState.votingRemaining !== undefined &&
        pauseState.votingRemaining > 0
    ) {

        game.voting.endsAt =
            Date.now() +
            pauseState.votingRemaining;

        const scene =
            game.currentScene;

        game.votingTimeout =
            setTimeout(
                () => {

                    game.votingTimeout =
                        null;

                    if (
                        game.status !== "playing"
                    ) {
                        return;
                    }

                    finishSceneVoting(
                        game,
                        scene
                    );

                },
                pauseState.votingRemaining
            );


        io.to(
            `game_${game.id}`
        ).emit(
            "voting:resumed",
            {
                endsAt:
                    game.voting.endsAt,

                round:
                    game.voting.round
            }
        );

    }


    // ------------------------------------------
    // Восстанавливаем transition
    // ------------------------------------------

    if (
        pauseState.transitionRemaining !== null &&
        pauseState.transitionRemaining !== undefined &&
        pauseState.transitionRemaining > 0
    ) {

        game.transitionEndsAt =
            Date.now() +
            pauseState.transitionRemaining;

        game.transitionTimeout =
            setTimeout(
                () => {

                    game.transitionTimeout =
                        null;

                    game.transitionEndsAt =
                        null;

                    if (
                        game.status !== "playing"
                    ) {
                        return;
                    }

                    moveToNextScene(
                        game
                    );

                },
                pauseState.transitionRemaining
            );

    }


    // ------------------------------------------
    // Если таймер сцены закончился во время паузы
    // ------------------------------------------

    if (
        pauseState.sceneTimerRemaining !== null &&
        pauseState.sceneTimerRemaining !== undefined &&
        pauseState.sceneTimerRemaining <= 0 &&
        !game.voting?.active &&
        !game.transitionTimeout
    ) {

        setTimeout(
            () => {

                if (
                    game.status !== "playing"
                ) {
                    return;
                }

                moveToNextScene(
                    game
                );

            },
            0
        );

    }


    // ------------------------------------------
    // Очищаем pause state
    // ------------------------------------------

    game.pauseState =
        null;


    // ------------------------------------------
    // Сообщаем игрокам
    // ------------------------------------------

    io.to(
        `game_${game.id}`
    ).emit(
        "game:resumed",
        {
            gameId: game.id,

            timer:
                game.sceneTimer,

            voting:
                game.voting
                    ? {
                        active:
                            game.voting.active,

                        endsAt:
                            game.voting.endsAt,

                        round:
                            game.voting.round,

                        allowedChoices:
                            game.voting.allowedChoices
                                ? [
                                    ...game.voting.allowedChoices
                                ]
                                : null
                    }
                    : null
        }
    );


    console.log(
        `Игра ${game.id} продолжена`
    );

    return true;
}

function generateGameCode() {

    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

    let code;

    do {

        code = "";

        for (let i = 0; i < 5; i++) {

            const index =
                Math.floor(Math.random() * chars.length);

            code += chars[index];
        }

    } while (games.has(code));

    return code;
}

// -------------------------------------------------
// SEND PLAYER STATE (для восстановления)
// -------------------------------------------------
function sendPlayerState(socket, game, player = {}) {
    socket.emit("player:restore_state", {
        gameId: game.id,
    
        nickname: player.nickname,
    
        team: player.team,
        house: player.house,
        gameType: game.gameType || "harry-potter",
        snitchAnswer: player.snitchAnswer || null,
        garlandAnswer: player.garlandAnswer || null,
        score: player.score,
    
        status: game.status,
    
        scene: publicGameScene(game),
        answerReveal: game.answerReveal ?? null,
        cloakAnswer: player.cloakAnswer ?? null,
        potionAnswer: player.potionAnswer || [],
        negativePotionAnswer: player.negativePotionAnswer || [],
        treeRole: game.currentScene?.id !== "tree-spell" ? null : socket.data.observer
            ? { solvedHouses: Object.keys(game.treeTeams).filter(id => game.treeTeams[id].solved) }
            : treeRole(game, player),
    
        sceneState: player.sceneState,
    
        choiceId:
            player.sceneState?.choiceId ??
            player.currentChoice ??
            null,
    
        timer: game.sceneTimer
            ? { ...game.sceneTimer, serverNow: Date.now() }
            : Number.isFinite(game.pauseState?.sceneTimerRemaining)
                ? { remainingMs: game.pauseState.sceneTimerRemaining }
                : null,
    
        voting: game.voting
            ? {
                active: game.voting.active,
                endsAt: game.voting.endsAt
            }
            : null,
    
        pauseState:
            game.pauseState
                ? {
                    sceneTimerRemaining:
                        game.pauseState.sceneTimerRemaining,
    
                    votingRemaining:
                        game.pauseState.votingRemaining,
    
                    transitionRemaining:
                        game.pauseState.transitionRemaining
                }
                : null
    });
}



function getHouseScores(game) {
    const scores = { gryffindor: 0, slytherin: 0, ravenclaw: 0, hufflepuff: 0 };
    for (const player of game.players.values()) {
        if (Object.hasOwn(scores, player.house)) scores[player.house] += player.score || 0;
    }
    for (const [house, bonus] of Object.entries(game.houseBonuses || {})) {
        if (Object.hasOwn(scores, house)) scores[house] += bonus;
    }
    return scores;
}
function broadcastHouseScores(game) {
    // House totals stay server-side until the final results scene.
}
function broadcastLobbyUpdate(game) {
    const players = [...game.players.values()].map(player => ({
        id: player.id, nickname: player.nickname, house: player.house, team: player.team
    }));
    if (game.adminSocketId) io.to(game.adminSocketId).emit("lobby:update", {
        gameId: game.id, gameType: game.gameType || "harry-potter", status: game.status, players
    });
    broadcastHouseScores(game);
}
function isValidAdminToken(game, token) {
    if (typeof token !== "string" || !/^[0-9a-f]{64}$/.test(token)) return false;
    const actual = Buffer.from(token, "hex");
    const expected = Buffer.from(game.adminToken, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function startSceneVoting(game, scene) {

    if (game.votingTimeout) {
        clearTimeout(game.votingTimeout);
        game.votingTimeout = null;
    }
    const duration = scene.voting?.duration || 15;

    game.voting = {
        active: true,
    
        choices: new Map(),
    
        endsAt:
            Date.now() +
            duration * 1000
    };

    console.log(
        `[VOTING START DEBUG] game=${game.id} ` +
        `scene=${game.currentScene?.id} ` +
        `duration=${duration} ` +
        `endsAt=${game.voting.endsAt}`
    );
    console.log(
        `Голосование началось: ${game.id} / ${scene.id}`
    );

    io.to(
        `game_${game.id}`
    ).emit(
        "voting:started",
        {
            duration,
            endsAt: game.voting.endsAt,
            scene: game.currentScene
        }
    );

    game.votingTimeout =
        setTimeout(
            () => {

                game.votingTimeout = null;

                if (game.status !== "playing") {
                    return;
                }

                finishSceneVoting(
                    game,
                    scene
                );

            },
            duration * 1000
        );
}

function awardVotingPoints(game, scene, winner) {

    const winningChoice =
        scene.choices.find(
            choice =>
                choice.id === winner
        );


    if (!winningChoice) {

        console.error(
            `Не найден победивший вариант: ${winner}`
        );

        return;
    }


    console.log(
        `Начисляем очки за вариант: ${winner}`
    );


    for (
        const player of game.players.values()
    ) {

        // Игрок не сделал выбор

        if (!player.currentChoice) {

            console.log(
                `Игрок ${player.nickname} ` +
                `не голосовал. Очки не начисляются.`
            );

            continue;
        }


        let points;


        // Игрок выбрал победивший вариант

        if (
            player.currentChoice === winner
        ) {

            if (
                player.team ===
                winningChoice.team
            ) {

                points =
                    winningChoice.points.ownTeam;

            } else {

                points =
                    winningChoice.points.otherTeam;

            }

        } else {

            // Игрок выбрал проигравший вариант

            points = 0;

        }


        player.score += points;


        console.log(
            `Игрок ${player.nickname}: ` +
            `+${points} очков. ` +
            `Всего: ${player.score}`
        );
    }
    broadcastHouseScores(game);

}

/**
 * Перевести игру на следующую сцену.
 * Если у текущей сцены указано поле `nextSceneId`,
 * загружаем соответствующий модуль из папки game/scenes,
 * меняем `game.currentScene`, очищаем состояние голосования
 * и рассылаем клиентам событие `game:started`.
 * При отсутствии следующей сцены игра считается завершённой.
 */
/**
 * Перевести игру на следующую сцену.
 *
 * Приоритет:
 * 1. game.nextSceneId — переход, выбранный победившим вариантом
 * 2. game.currentScene.nextSceneId — общий переход сцены
 * 3. если ничего нет — игра завершена
 */
function startStoryPhase(game, scene) {
    if (Object.hasOwn(REVEALED_ANSWER_IDS, scene.id) || scene.id === "snitch-flight" || scene.id === "tree-spell") {
        beginRound(game.players.values(), scene);
    }
    game.answerReveal = null;
    game.tournamentResults = scene.id === "novel-18" ? getTournamentResults(game) : null;
    if (scene.type === "tree_spell") {
        startTreeSpell(game, scene);
        return;
    }
    game.currentScene = scene;
    if (scene.id === "snitch-flight") {
        game.snitchFlightStartedAt = Date.now();
        for (const player of game.players.values()) {
            player.flightCaughtWindows = new Set();
            player.lastFlightClickAt = 0;
        }
    }
    if (scene.id === "potion-recipe") game.potionStartedAt = Date.now();
    if (scene.id === "snitch-theft") for (const p of game.players.values()) p.snitchAnswer = null;
    if (scene.id === "garland-fire") for (const p of game.players.values()) p.garlandAnswer = null;
    if (scene.id === "invisibility-cloak") for (const p of game.players.values()) p.cloakAnswer = null;
    if (scene.id === "potion-recipe") for (const p of game.players.values()) p.potionAnswer = [];
    if (scene.id === "potion-negative-test") for (const p of game.players.values()) p.negativePotionAnswer = [];
    startSceneTimer(game, scene.duration);
    io.to(`game_${game.id}`).emit("game:started", { scene: publicGameScene(game), timer: game.sceneTimer });
}
const REVEALED_ANSWER_IDS = {
    "snitch-theft": ["ron"],
    "garland-fire": ["incendio"],
    "invisibility-cloak": [invisibilityCloak.correctZone],
    "potion-recipe": potionRecipe.correctIds,
    "potion-negative-test": potionNegativeTest.correctIds
};

function moveToNextScene(game) {
    if (game.gameType !== "classic") {
        const sceneId = game.currentScene?.id;
        // Optional interlude belongs to this room only. Never mark teams as solved
        // or run scoring again when the backup supplies the missing keys.
        if (sceneId === "tree-spell") {
            const houses = Object.keys(TREE_SPELLS);
            const solvedHouses = houses.filter(id => game.treeTeams[id]?.solved);
            if (solvedHouses.length < houses.length) {
                startStoryPhase(game, {
                    id: "tree-recovery", type: "tree_recovery", duration: 8,
                    title: "Аварийное восстановление", solvedHouses,
                    storyScene: game.currentScene.storyScene
                });
                return;
            }
        }
        if (sceneId === "tree-recovery") {
            startStoryPhase(game, storyPhasesById.get("novel-17-after"));
            return;
        }
        const correctIds = REVEALED_ANSWER_IDS[sceneId];
        if (correctIds && !game.answerReveal) {
            game.answerReveal = { sceneId, correctIds };
            startSceneTimer(game, 3);
            io.to("game_" + game.id).emit("minigame:answer_reveal", {
                reveal: game.answerReveal,
                timer: game.sceneTimer
            });
            return;
        }
        const nextPhase = storyPhases[storyPhases.indexOf(game.currentScene) + 1];
        if (nextPhase) startStoryPhase(game, nextPhase);
        else finishTreeGame(game);
        return;
    }
    if (game.sceneTimerTimeout) {
        clearTimeout(game.sceneTimerTimeout);
        game.sceneTimerTimeout = null;
    }
    // --------------------------------------------------
    // ОПРЕДЕЛЯЕМ СЛЕДУЮЩУЮ СЦЕНУ
    // --------------------------------------------------

        const nextSceneId =
        game.nextSceneId ||
        game.currentScene?.nextSceneId;


        if (!nextSceneId) {

            console.log(
                `Сцена "${game.currentScene?.id ?? "none"}" не имеет следующей сцены — игра завершена.`
            );
            game.status = "finished";
            const results =
                [...game.players.values()]
                    .map(player => ({
                        nickname: player.nickname,
                        score: player.score
                    }))
                    .sort((a, b) => b.score - a.score);
        
            io.to(`game_${game.id}`).emit("game:finished", {
                results,
                // Scores stay private until the final tournament scene.
                correctSuspectId: game.currentScene?.id === "snitch-theft" ? "ron" : null
            });
        
            return;
        }


    // --------------------------------------------------
    // ПУТЬ К ФАЙЛУ СЦЕНЫ
    // --------------------------------------------------

    const nextScenePath =
        path.join(
            __dirname,
            "game",
            "scenes",
            nextSceneId
        );

    // --------------------------------------------------
    // ЗАГРУЖАЕМ СЦЕНУ
    // --------------------------------------------------

    let nextScene;


    try {

        delete require.cache[
            require.resolve(nextScenePath)
        ];

        nextScene =
            require(nextScenePath);

    } catch (err) {

        console.error(
            `Не удалось загрузить следующую сцену ` +
            `"${nextSceneId}" из ${nextScenePath}:`,
            err
        );

        console.log(
            `Игра остановлена на сцене ` +
            `"${game.currentScene?.id}".`
        );

        return;
    }


    // --------------------------------------------------
    // ЛОГ ПЕРЕХОДА
    // --------------------------------------------------

    console.log(
        `Переходим со сцены ` +
        `"${game.currentScene.id}" ` +
        `на "${nextScene.id}"`
    );


    // --------------------------------------------------
    // МЕНЯЕМ ТЕКУЩУЮ СЦЕНУ
    // --------------------------------------------------

    game.currentScene =
        nextScene;

    // ==================================================
    // ТАЙМЕР СЦЕНЫ
    // ==================================================
    const sceneDuration =
        nextScene.duration || 30;

    startSceneTimer(
        game,
        sceneDuration
    );

        if (nextScene.type === "bug_search") {

            for (const player of game.players.values()) {
        
                player.sceneState = {
        
                    foundBugs: [],
        
                    mistakes: 0,
        
                    answeredCards: [],

                    status: "playing"

                    
        
                };
        
            }
        
        }
    // --------------------------------------------------
    // ОЧИЩАЕМ ПРЕДЫДУЩИЙ ПЕРЕХОД
    // --------------------------------------------------

    delete game.nextSceneId;


    // --------------------------------------------------
    // СБРАСЫВАЕМ ГОЛОСОВАНИЕ
    // --------------------------------------------------

    game.voting = {

        active: false,
    
        choices: new Map(),
    
        endsAt: null
    
    };


    // --------------------------------------------------
    // СБРАСЫВАЕМ ВЫБОР ИГРОКОВ
    // --------------------------------------------------

    for (
        const player of
        game.players.values()
    ) {

        player.currentChoice =
            null;

    }


    // --------------------------------------------------
    // ОТПРАВЛЯЕМ НОВУЮ СЦЕНУ ИГРОКАМ
    // --------------------------------------------------

    io.to(
        `game_${game.id}`
    ).emit(
        "game:started",
        {
            scene: nextScene,
            timer: game.sceneTimer
        }
    );

    // --------------------------------------------------
    // ЗАПУСКАЕМ ГОЛОСОВАНИЕ
    // --------------------------------------------------

    if (
        nextScene.voting &&
        nextScene.voting.enabled
    ) {

        startSceneVoting(
            game,
            nextScene
        );

    }

}



// ---------------------------------------------------------------
// finishSceneVoting – теперь поддерживает переход
// ---------------------------------------------------------------
function finishSceneVoting(game, scene) {

    console.log(
        `[VOTING TIMER FIRED] game=${game.id} ` +
        `scene=${game.currentScene?.id} ` +
        `active=${game.voting?.active} ` +
        `choices=${game.voting?.choices?.size}`
    );

    if (!game.voting || !game.voting.active) {
        return;
    }

    game.voting.active = false;

    // --------------------------------------------------
    // СОБИРАЕМ ГОЛОСА
    // --------------------------------------------------

    const voteCounts = {};

    for (const choiceId of game.voting.choices.values()) {

        voteCounts[choiceId] =
            (voteCounts[choiceId] || 0) + 1;
    }


    const choices = scene.choices || [];


    // --------------------------------------------------
    // ПРОВЕРЯЕМ, ЕСТЬ ЛИ ВООБЩЕ ВАРИАНТЫ
    // --------------------------------------------------

    if (choices.length === 0) {

        console.log(
            `Нет вариантов для голосования: ${scene.id}`
        );

        io.to(`game_${game.id}`).emit(
            "voting:finished",
            {
                voteCounts,
                winner: null,
                winnerChoice: null,
                tie: false
            }
        );

        game.transitionEndsAt =
            Date.now() + 5000;

        game.transitionTimeout =
            setTimeout(
                () => {

                    game.transitionTimeout = null;
                    game.transitionEndsAt = null;

                    if (game.status !== "playing") {
                        return;
                    }

                    moveToNextScene(game);

                },
                5000
            );

        return;
    }


    let winner;
    let tie = false;


    // --------------------------------------------------
    // НИКТО НЕ ГОЛОСОВАЛ
    // --------------------------------------------------

    if (
        Object.keys(voteCounts).length === 0
    ) {

        winner =
            choices[
                Math.floor(
                    Math.random() * choices.length
                )
            ].id;

        console.log(
            `Никто не проголосовал. ` +
            `Случайно выбран вариант: ${winner}`
        );

    }


    // --------------------------------------------------
    // ЕСТЬ ГОЛОСА
    // --------------------------------------------------

    else {

        const maxVotes =
            Math.max(
                ...Object.values(voteCounts)
            );


        const winners =
            Object.entries(voteCounts)
                .filter(
                    ([choiceId, votes]) =>
                        votes === maxVotes
                )
                .map(
                    ([choiceId]) =>
                        choiceId
                );


        // --------------------------------------------------
        // НИЧЬЯ
        // --------------------------------------------------

        if (winners.length > 1) {

            tie = true;

            winner =
                winners[
                    Math.floor(
                        Math.random() * winners.length
                    )
                ];

            console.log(
                `Ничья: ${winners.join(", ")}. ` +
                `Случайно выбран победитель: ${winner}`
            );

        }


        // --------------------------------------------------
        // ЕДИНСТВЕННЫЙ ПОБЕДИТЕЛЬ
        // --------------------------------------------------

        else {

            winner = winners[0];

            console.log(
                `Победитель голосования: ${winner} ` +
                `(${maxVotes} голосов)`
            );
        }
    }


    // --------------------------------------------------
    // НАХОДИМ ВЫИГРАВШИЙ ВАРИАНТ
    // --------------------------------------------------

    const winningChoice =
        choices.find(
            choice =>
                choice.id === winner
        );


    if (!winningChoice) {

        console.error(
            `Не найден вариант-победитель: ${winner}`
        );

        io.to(`game_${game.id}`).emit(
            "voting:finished",
            {
                voteCounts,
                winner: null,
                winnerChoice: null,
                tie
            }
        );

        game.transitionEndsAt =
            Date.now() + 5000;

        game.transitionTimeout =
            setTimeout(
                () => {

                    game.transitionTimeout = null;
                    game.transitionEndsAt = null;

                    if (game.status !== "playing") {
                        return;
                    }

                    moveToNextScene(game);

                },
                5000
            );

        return;
    }


    // --------------------------------------------------
    // НАЧИСЛЯЕМ ОЧКИ
    // --------------------------------------------------

    awardVotingPoints(
        game,
        scene,
        winner
    );


    // --------------------------------------------------
    // ОПРЕДЕЛЯЕМ СЛЕДУЮЩУЮ СЦЕНУ
    // --------------------------------------------------

    game.nextSceneId =
        winningChoice.nextSceneId ||
        scene.nextSceneId ||
        null;


    // --------------------------------------------------
    // ОТПРАВЛЯЕМ РЕЗУЛЬТАТ КЛИЕНТАМ
    // --------------------------------------------------

    io.to(`game_${game.id}`).emit(
        "voting:finished",
        {
            voteCounts,
            winner,
            winnerChoice: winningChoice,
            tie
        }
    );


    console.log(
        `Голосование завершено: ${game.id} / ${scene.id}`
    );

    console.log(
        `Итоговый вариант: ${winningChoice.id}`
    );

    console.log(
        `Следующая сцена: ${game.nextSceneId}`
    );


    // --------------------------------------------------
    // TRANSITION 5 СЕКУНД
    // --------------------------------------------------

    game.transitionEndsAt =
        Date.now() + 5000;

    game.transitionTimeout =
        setTimeout(
            () => {

                game.transitionTimeout = null;
                game.transitionEndsAt = null;

                if (game.status !== "playing") {
                    return;
                }

                moveToNextScene(game);

            },
            5000
        );
        console.log(
            `[FINISH VOTING DONE] game=${game.id} ` +
            `scene=${game.currentScene?.id}`
        );
}



// --------------------------------------------------
// SOCKET.IO
// --------------------------------------------------

io.on("connection", (socket) => {
    // Observers only receive room broadcasts. Never register player/admin
    // commands, assign a house or replace the controlling admin socket.
    const auth = socket.handshake.auth;
    if (auth?.observer === true) {
        const game = games.get(auth.gameId);
        if (!game || game.gameType === "classic" || !isValidAdminToken(game, auth.adminToken)) {
            socket.emit("observer:error");
            socket.disconnect(true);
            return;
        }
        socket.data.observer = true;
        socket.join(`game_${game.id}`);
        sendPlayerState(socket, game);
        return;
    }

    console.log(
        "Подключение:",
        socket.id
    );


    socket.on(
        "bugsearch:card_selected",
        ({ cardId, answer }) => {
    
            if (!socket.gameId) {
                return;
            }
    
            const game =
                games.get(socket.gameId);
    
            if (!game) {
                return;
            }
    
            const scene =
                game.currentScene;
    
            if (
                !scene ||
                scene.type !== "bug_search"
            ) {
                return;
            }
    
            const player =
                [...game.players.values()]
                    .find(
                        player =>
                            player.socketId === socket.id
                    );
    
            if (!player) {
                return;
            }
    
            // ------------------------------------------
            // ПРОВЕРЯЕМ СОСТОЯНИЕ ИГРОКА
            // ------------------------------------------
    
            if (
                !player.sceneState ||
                player.sceneState.status !== "playing"
            ) {
                return;
            }
    
            // ------------------------------------------
            // ПРОВЕРЯЕМ ОТВЕТ
            // ------------------------------------------
    
            if (
                answer !== "bug" &&
                answer !== "no_bug"
            ) {
                console.log(
                    `Некорректный ответ игрока: ${answer}`
                );
    
                return;
            }
    
            // ------------------------------------------
            // ИЩЕМ КАРТОЧКУ
            // ------------------------------------------
    
            const card =
                scene.cards.find(
                    card =>
                        card.id === cardId
                );
    
            if (!card) {
                return;
            }
    
            // ------------------------------------------
            // ПРОВЕРЯЕМ, НЕ ОТВЕЧАЛ ЛИ УЖЕ
            // ------------------------------------------
    
            if (
                player.sceneState.answeredCards &&
                player.sceneState.answeredCards.includes(cardId)
            ) {
                return;
            }
    
            // ------------------------------------------
            // СОЗДАЁМ МАССИВ ОТВЕЧЕННЫХ КАРТОЧЕК
            // ------------------------------------------
    
            if (!player.sceneState.answeredCards) {
    
                player.sceneState.answeredCards = [];
    
            }
    
            player.sceneState.answeredCards.push(
                cardId
            );
    
            // ------------------------------------------
            // ОПРЕДЕЛЯЕМ, ЕСТЬ ЛИ НА КАРТОЧКЕ БАГ
            // ------------------------------------------
    
            const isBug =
                scene.bugs.includes(cardId);
    
            // Правильность ответа:
            //
            // bug + есть баг       = правильно
            // no_bug + нет бага    = правильно
            //
    
            const correct =
                (
                    answer === "bug" &&
                    isBug
                ) ||
                (
                    answer === "no_bug" &&
                    !isBug
                );
    
            console.log(
                `Игрок ${player.nickname}: ` +
                `${cardId} | ` +
                `ответ: ${answer} | ` +
                `баг: ${isBug} | ` +
                `правильно: ${correct}`
            );
    
            // ==================================================
            // НЕПРАВИЛЬНЫЙ ОТВЕТ
            // ==================================================
    
            if (!correct) {
    
                player.sceneState.mistakes++;
    
                console.log(
                    `Игрок ${player.nickname}: ` +
                    `ошибка ${player.sceneState.mistakes}/2`
                );
    
                // ------------------------------------------
                // ВТОРАЯ ОШИБКА
                // ------------------------------------------
    
                if (
                    player.sceneState.mistakes >= 2
                ) {
    
                    player.sceneState.status =
                        "lost";
    
                    socket.emit(
                        "bugsearch:result",
                        {
                            cardId,
    
                            answer,
    
                            correct: false,
    
                            found:
                                player.sceneState.foundBugs.length,
    
                            totalBugs:
                                scene.bugs.length,
    
                            mistakes:
                                player.sceneState.mistakes,
    
                            finished: true,
    
                            result: "lose",
    
                            points: 0
                        }
                    );
    
                    console.log(
                        `Игрок ${player.nickname} ` +
                        `проиграл bug_search`
                    );
    
                    return;
                }
    
                // ------------------------------------------
                // ПЕРВАЯ ОШИБКА
                // ------------------------------------------
    
                socket.emit(
                    "bugsearch:result",
                    {
                        cardId,
    
                        answer,
    
                        correct: false,
    
                        found:
                            player.sceneState.foundBugs.length,
    
                        totalBugs:
                            scene.bugs.length,
    
                        mistakes:
                            player.sceneState.mistakes,
    
                        finished: false,
    
                        result: null,
    
                        points: 0
                    }
                );
    
                return;
            }
    
            // ==================================================
            // ПРАВИЛЬНЫЙ ОТВЕТ
            // ==================================================
    
            console.log(
                `Игрок ${player.nickname}: ` +
                `правильно ответил по ${cardId}`
            );
    
            // ------------------------------------------
            // ЕСЛИ ЭТО БАГ — ДОБАВЛЯЕМ В НАЙДЕННЫЕ
            // ------------------------------------------
    
            if (isBug) {
    
                player.sceneState.foundBugs.push(
                    cardId
                );
    
            }
    
            const found =
                player.sceneState.foundBugs.length;
    
            const totalBugs =
                scene.bugs.length;
    
            // ------------------------------------------
            // ВСЕ БАГИ НАЙДЕНЫ
            // ------------------------------------------
    
            if (
                found >= totalBugs
            ) {
    
                player.sceneState.status =
                    "won";
    
                const points =
                    scene.points || 0;
    
                player.score += points;
                broadcastHouseScores(game);
    
                console.log(
                    `Игрок ${player.nickname} ` +
                    `нашёл ВСЕ БАГИ. ` +
                    `+${points} очков`
                );
    
                socket.emit(
                    "bugsearch:result",
                    {
                        cardId,
    
                        answer,
    
                        correct: true,
    
                        found,
    
                        totalBugs,
    
                        mistakes:
                            player.sceneState.mistakes,
    
                        finished: true,
    
                        result: "win",
    
                        points
                    }
                );
    
                return;
            }
    
            // ------------------------------------------
            // ПРАВИЛЬНЫЙ ОТВЕТ, НО ИГРА ПРОДОЛЖАЕТСЯ
            // ------------------------------------------
    
            socket.emit(
                "bugsearch:result",
                {
                    cardId,
    
                    answer,
    
                    correct: true,
    
                    found,
    
                    totalBugs,
    
                    mistakes:
                        player.sceneState.mistakes,
    
                    finished: false,
    
                    result: null,
    
                    points: 0
                }
            );
    
        }
    );
    // ==================================================
    // ADMIN: CREATE GAME
    // ==================================================

    socket.on(
        "admin:create_game",
        ({ gameType } = {}) => {
            const selectedGameType = gameType === "classic" ? "classic" : "harry-potter";
    
            const gameId =
                generateGameCode();
    
            const game = {
    
                id: gameId,
                gameType: selectedGameType,
    
                status: "lobby",
    
                currentScene: null,
    
                sceneTimer: null,
    
                sceneTimerTimeout: null,
    
                transitionTimeout: null,
    
                transitionEndsAt: null,
    
                votingTimeout: null,
    
                voting: null,
    
                pauseState: null,
    
                players: new Map(),
                nextHouseIndex: 0,
                adminToken: randomBytes(32).toString("hex"),
                adminSocketId: socket.id,
                houseBonuses: {},
    
                kickedPlayers: new Set()
    
            };
    
            games.set(
                gameId,
                game
            );
    
            socket.join(
                `game_${gameId}`
            );
    
            socket.gameId =
                gameId;
    
            socket.isAdmin =
                true;
    
            console.log(
                `Создана новая игра: ${gameId}`
            );
    
            socket.emit("admin:game_created", { gameId, gameType: game.gameType, adminToken: game.adminToken, storyNavigation });
    
        }
    );

    socket.on("admin:restore_game", ({ gameId, adminToken } = {}) => {
        const id = typeof gameId === "string" ? gameId.trim().toUpperCase() : "";
        const game = games.get(id);
        if (!game || !isValidAdminToken(game, adminToken)) {
            socket.emit("admin:restore_error", {
                message: "Игра не найдена или доступ администратора недействителен."
            });
            return;
        }
        const previous = io.sockets.sockets.get(game.adminSocketId);
        if (previous && previous.id !== socket.id) {
            previous.isAdmin = false;
            previous.leave(`game_${id}`);
        }
        socket.join(`game_${id}`);
        socket.gameId = id;
        socket.isAdmin = true;
        game.adminSocketId = socket.id;
        socket.emit("admin:game_restored", {
            tournamentResults: game.tournamentResults,
            gameId: id, gameType: game.gameType || "harry-potter", status: game.status, paused: game.status === "paused",
            scene: game.currentScene ? { id: game.currentScene.id, title: game.currentScene.title, storyScene: game.currentScene.storyScene } : null,
            storyNavigation
        });
        broadcastLobbyUpdate(game);
    });

        // ==================================================
        // PLAYER: JOIN GAME
        // ==================================================
        socket.on(
            "player:join_game",
            ({ gameId, nickname, playerId, restoreOnly = false } = {}) => {

                /* ----------------------------------------------------------------------
                * 1️⃣  Подготовка и базовая валидация входных параметров
                * ---------------------------------------------------------------------- */
                const normalizedGameId    = gameId?.trim().toUpperCase() ?? "";
                const normalizedNick     = nickname?.trim() ?? "";
                const normalizedPlayerId = playerId ?? "";

                // -----------------------------------------
                // Игра должна существовать
                // -----------------------------------------
                const game = games.get(normalizedGameId);
                if (!game) {
                    socket.emit("player:join_error", {
                        message: "Игра с таким кодом не найдена."
                    });
                    return;
                }

                /* ----------------------------------------------------------------------
                * 2️⃣  Переподключение (уже известный playerId)
                * ---------------------------------------------------------------------- */
                const existingPlayer = game.players.get(normalizedPlayerId);
                if (existingPlayer) {

                    console.log(
                        `Игрок ${existingPlayer.nickname} (${existingPlayer.id}) ` +
                        `переподключается к партии ${normalizedGameId}`
                    );

                    // Only the latest connection can receive updates or submit answers.
                    const previous = io.sockets.sockets.get(existingPlayer.socketId);
                    if (previous && previous !== socket && previous.gameId === game.id && !previous.isAdmin) {
                        previous.gameId = null;
                        previous.emit("player:transferred");
                        previous.disconnect(true);
                    }
                    existingPlayer.socketId = socket.id;
                    existingPlayer.kicked   = false;          // если был кикнут – снимаем отметку
                    if (game.kickedPlayers) {
                        game.kickedPlayers.delete(normalizedPlayerId);
                    }

                    socket.join(`game_${normalizedGameId}`);
                    socket.gameId = normalizedGameId;
                    socket.isAdmin = false;

                    // Сообщаем клиенту, что это восстановление
                    socket.emit("player:joined", {
                        gameId: normalizedGameId,
                        nickname: existingPlayer.nickname,
                        house: existingPlayer.house,
                        team: existingPlayer.team,
                        gameType: game.gameType || "harry-potter",
                        restored: true           // <-- важный флаг
                    });

                    // Отсылаем полное состояние игрока
                    sendPlayerState(socket, game, existingPlayer);

                    // Обновляем лист лобби
                    broadcastLobbyUpdate(game);
                    return;
                }

                /* ----------------------------------------------------------------------
                * 3️⃣  Новый игрок (playerId ещё не известен в игре)
                * ---------------------------------------------------------------------- */

                if (restoreOnly === true) {
                    socket.emit("player:join_error", {
                        message: "Предыдущий вход не восстановлен. Введите никнейм."
                    });
                    return;
                }

                // Игра должна находиться в лобби
                if (game.status !== "lobby") {
                    socket.emit("player:join_error", {
                        message: "Игра уже началась."
                    });
                    return;
                }

                // Ник обязателен
                if (!normalizedNick) {
                    socket.emit("player:join_error", {
                        message: "Введите никнейм."
                    });
                    return;
                }

                // playerId обязателен
                if (!normalizedPlayerId) {
                    socket.emit("player:join_error", {
                        message: "Не удалось определить игрока. Обновите страницу."
                    });
                    return;
                }

                // Проверка на исключение администратором
                if (game.kickedPlayers && game.kickedPlayers.has(normalizedPlayerId)) {
                    console.log(
                        `Игрок ${normalizedPlayerId} попытался вернуться после исключения`
                    );
                    socket.emit("player:join_error", {
                        message: "Вы были исключены из игры администратором."
                    });
                    return;
                }

                // Ник должен быть уникален внутри партии
                const nickTaken = [...game.players.values()].some(p =>
                    p.nickname?.toLowerCase() === normalizedNick.toLowerCase()
                );
                if (nickTaken) {
                    socket.emit("player:join_error", {
                        message: "Такой никнейм уже занят."
                    });
                    return;
                }

                // Создаём объект игрока
                const player = {
                    id: normalizedPlayerId,
                    socketId: socket.id,
                    nickname: normalizedNick,
                    house: game.gameType === "classic" ? null : assignNextHouse(game),
                    team: null,
                    score: 0,
                    currentChoice: null,
                    sceneState: null,
                    kicked: false
                };

                player.team = game.gameType === "classic"
                    ? ["strategist", "joker", "critic"][game.players.size % 3]
                    : player.house;
                game.players.set(normalizedPlayerId, player);

                // Привязываем сокет к комнате
                socket.join(`game_${normalizedGameId}`);
                socket.gameId = normalizedGameId;
                socket.isAdmin = false;

                console.log(
                    `Игрок ${normalizedNick} вошёл в игру ${normalizedGameId}`
                );

                // --------------------- ОТПРАВЛЯЕМ СОБЫТИЕ О ПОДКЛЮЧЕНИИ ---------------------
                socket.emit(
                    "player:joined",
                    {
                        gameId: normalizedGameId,
                        nickname: normalizedNick,
                        house: player.house,
                        team: player.team,
                        gameType: game.gameType || "harry-potter",
                        restored: false             // <-- новый игрок, а не восстановление
                    }
                );

                // Обновляем список игроков в лобби
                broadcastLobbyUpdate(game);

                // Дальше ничего не делаем – дальше клиент получит
                // остальные события (game:started и т.д.) от сервера.
                return;
            }
        );




// ==================================================
// PLAYER: CHOICE
// ==================================================

socket.on(
    "player:choice",
    ({ choiceId }) => {

        console.log(
            `[CHOICE DEBUG] socket=${socket.id} ` +
            `game=${socket.gameId} ` +
            `choice=${choiceId} ` +
            `scene=${games.get(socket.gameId)?.currentScene?.id} ` +
            `votingActive=${games.get(socket.gameId)?.voting?.active}`
        );
        console.log(
            `Игрок ${socket.id} выбрал: ${choiceId}`
        );


        // ------------------------------------------
        // ПРОВЕРЯЕМ ИГРУ
        // ------------------------------------------

        if (!socket.gameId) {
            return;
        }


        const game =
            games.get(
                socket.gameId
            );


        if (!game) {
            return;
        }


        // ------------------------------------------
        // ИГРА ДОЛЖНА ИДТИ
        // ------------------------------------------

        if (game.status !== "playing") {
            return;
        }


        // ------------------------------------------
        // ПРОВЕРЯЕМ ГОЛОСОВАНИЕ
        // ------------------------------------------

        if (
            !game.voting ||
            !game.voting.active
        ) {

            console.log(
                "Голосование сейчас не активно."
            );

            return;
        }


        // ------------------------------------------
        // ИЩЕМ ИГРОКА
        // ------------------------------------------

        const player =
            [...game.players.values()]
                .find(
                    player =>
                        player.socketId ===
                        socket.id
                );


        if (!player) {
            return;
        }


        // ------------------------------------------
        // ПРОВЕРЯЕМ СЦЕНУ
        // ------------------------------------------

        const scene =
            game.currentScene;


        if (
            !scene ||
            !scene.choices ||
            !Array.isArray(scene.choices)
        ) {

            console.error(
                "Текущая сцена некорректна:",
                scene
            );

            return;
        }


        // ------------------------------------------
        // ИЩЕМ ВЫБРАННЫЙ ВАРИАНТ
        // ------------------------------------------

        const choice =
            scene.choices.find(
                choice =>
                    choice.id ===
                    choiceId
            );


        if (!choice) {

            console.log(
                `Неизвестный вариант: ${choiceId}`
            );

            return;
        }


       // ------------------------------------------
        // СОХРАНЯЕМ / ОБНОВЛЯЕМ ВЫБОР
        // ------------------------------------------

        game.voting.choices.set(
            player.id,
            choiceId
        );

        player.currentChoice =
            choiceId;

                console.log(
                    `Игрок ${player.nickname} ` +
                    `выбрал вариант: ${choiceId}`
                );


        // ------------------------------------------
        // ОТВЕТ ИГРОКУ
        // ------------------------------------------

        socket.emit(
            "player:choice_result",
            {
                choiceId
            }
        );

    }
);


    // ==================================================
    // ADMIN: START GAME
    // ==================================================

    socket.on(
        "admin:start_game",
        () => {

            // Проверяем, что это админ

            if (!socket.isAdmin) {

                console.log(
                    "Попытка запуска игры не администратором"
                );

                return;
            }


            if (!socket.gameId) {
                return;
            }


            const game =
                games.get(
                    socket.gameId
                );


            if (!game) {
                return;
            }


            // Игра уже идёт

            if (game.status !== "lobby") {

                socket.emit(
                    "admin:start_error",
                    {
                        message:
                            "Игра уже запущена."
                    }
                );

                return;
            }


            // Нельзя запустить игру без игроков

            if (game.players.size === 0) {

                socket.emit(
                    "admin:start_error",
                    {
                        message:
                            "Нельзя начать игру без игроков."
                    }
                );

                return;
            }

            // ==========================================
            // ЗАПУСК
            // ==========================================

            game.status = "playing";

            // Обновляем данные в админке

            broadcastLobbyUpdate(game);


            const openingScene = game.gameType === "classic" ? introScene : storyPhases[0];
            game.currentScene = openingScene;
            // Both game modes use the existing shared server-side scene timer.
            startSceneTimer(game, openingScene.duration);

            game.voting = {
                active: false,
                choices: new Map(),
                endsAt: null
            };

            console.log(
                `ИГРА ${game.id} НАЧАЛАСЬ`
            );

            // Отправляем всем сцену intro

            io.to(
                `game_${game.id}`
            ).emit(
                "game:started",
                {
                    scene: openingScene,
                    timer: game.sceneTimer
                }
            );

            // This scene uses individual server-validated answers, not voting.

        }
    );

    // One answer per player; no score or correct answer is exposed before timeout.
    socket.on("snitch:answer", ({ suspectId } = {}) => {
        if (!socket.gameId) return;
        const game = games.get(socket.gameId);
        if (game?.answerReveal) return;
        if (!game || game.status !== "playing" ||
            game.currentScene?.id !== "snitch-theft" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        if (!snitchScene.suspects.some(suspect => suspect.id === suspectId)) return;
        // Revisions are allowed until the shared deadline. Only the latest
        // answer counts; remove any previously awarded points before updating.
        if (player.snitchAnswer === "ron") player.score -= snitchScene.points;
        player.snitchAnswer = suspectId;
        recordAnswer(game, player, suspectId === "ron");
        if (suspectId === "ron") player.score += snitchScene.points;
        socket.emit("snitch:answer_saved", { suspectId });
    });

    // Use the same green windows for scoring and the player display.
    socket.on("snitch:flight_click", () => {
        if (!socket.gameId) return;
        const game = games.get(socket.gameId);
        if (!game || game.status !== "playing" || game.currentScene?.id !== "snitch-flight" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        const now = Date.now();
        if (now - (player.lastFlightClickAt || 0) < 250) return;
        player.lastFlightClickAt = now;
        const elapsed = snitchFlight.duration * 1000 - (game.sceneTimer.endsAt - now);
        const windowIndex = snitchFlight.greenWindows.findIndex(t =>
            elapsed >= t * 1000 && elapsed < t * 1000 + snitchFlight.greenDurationMs);
        let delta;
        if (windowIndex >= 0) {
            if (!player.flightCaughtWindows) player.flightCaughtWindows = new Set();
            if (player.flightCaughtWindows.has(windowIndex)) return;
            player.flightCaughtWindows.add(windowIndex);
            delta = snitchFlight.greenPoints;
        } else {
            delta = snitchFlight.redPoints;
        }
        player.score += delta;
        recordAnswer(game, player, windowIndex, now);
        socket.emit("snitch:flight_result", { delta, score: player.score });
    });

    socket.on("garland:answer", ({ answerId } = {}) => {
        if (!socket.gameId || typeof answerId !== "string") return;
        const game = games.get(socket.gameId);
        if (game?.answerReveal) return;
        if (!game || game.status !== "playing" || game.currentScene?.id !== "garland-fire" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        if (!garlandFire.options.some(option => option.id === answerId)) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        const previousCorrect = player.garlandAnswer === "incendio";
        const nextCorrect = answerId === "incendio";
        if (previousCorrect !== nextCorrect) player.score += nextCorrect ? garlandFire.points : -garlandFire.points;
        player.garlandAnswer = answerId;
        recordAnswer(game, player, nextCorrect);
        socket.emit("garland:answer_result", { answerId });
    });

    // The recipe's correct IDs are never sent to players during the selection phase.
    socket.on("tree:submit", ({ phrase } = {}) => {
        if (!socket.gameId || typeof phrase !== "string" || phrase.length > 200) return;
        const game = games.get(socket.gameId);
        if (!game || game.status !== "playing" || game.currentScene?.id !== "tree-spell" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        const team = player && game.treeTeams?.[player.house];
        if (!team?.assignments.has(player.id) || team.solved) return;
        if (normalizeSpell(phrase) !== normalizeSpell(team.phrase)) {
            recordAnswer(game, player, false);
            socket.emit("tree:submit_result", {correct:false});
            return;
        }
        const placementIndex = Object.values(game.treeTeams).filter(entry => entry.solved).length;
        const { submitter, teammate } = TREE_PLACEMENT_POINTS[placementIndex];
        team.solved = true;
        recordAnswer(game, player, true);
        for (const member of game.players.values()) {
            if (member.house === player.house) {
                member.score += member.id === player.id ? submitter : teammate;
            }
        }
        const { text, voice } = treeHouseAnnouncements[player.house];
        io.to("game_" + game.id).emit("tree:house_solved", {
            house: player.house,
            announcement: { text, voice }
        });
        socket.emit("tree:submit_result", {correct:true});
        if (placementIndex + 1 === Object.keys(TREE_SPELLS).length) {
            // Let the final house announcement play before leaving the minigame.
            const remainingMs = game.sceneTimer.endsAt - Date.now();
            const announcementMs = novelAudioDurations[voice] ?? 0;
            if (announcementMs > 0 && announcementMs < remainingMs) {
                startSceneTimer(game, announcementMs / 1000);
            } else if (announcementMs === 0) {
                moveToNextScene(game);
            }
        }
    });

    socket.on("potion-negative:answer", ({ optionIds } = {}) => {
        if (!socket.gameId || !Array.isArray(optionIds) || optionIds.length > 2) return;
        const game = games.get(socket.gameId);
        if (game?.answerReveal) return;
        if (!game || game.status !== "playing" || game.currentScene?.id !== "potion-negative-test" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        const validIds = new Set(potionNegativeTest.options.map(option => option.id));
        if (new Set(optionIds).size !== optionIds.length || optionIds.some(id => !validIds.has(id))) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        player.score += selectionPoints(optionIds, potionNegativeTest) -
            selectionPoints(player.negativePotionAnswer || [], potionNegativeTest);
        player.negativePotionAnswer = optionIds.slice();
        recordAnswer(game, player, optionIds);
        socket.emit("potion-negative:answer_result", { optionIds: player.negativePotionAnswer });
    });

    socket.on("potion:answer", ({ ingredientIds } = {}) => {
        if (!socket.gameId || !Array.isArray(ingredientIds) || ingredientIds.length > 6) return;
        const game = games.get(socket.gameId);
        if (game?.answerReveal) return;
        if (!game || game.status !== "playing" || game.currentScene?.id !== "potion-recipe" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt ||
            Date.now() < game.sceneTimer.endsAt - (potionRecipe.duration - potionRecipe.memorizeSeconds) * 1000) return;
        const valid = new Set(potionRecipe.ingredients.map(item => item.id));
        if (new Set(ingredientIds).size !== ingredientIds.length || ingredientIds.some(id => !valid.has(id))) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        player.score += selectionPoints(ingredientIds, potionRecipe) -
            selectionPoints(player.potionAnswer || [], potionRecipe);
        player.potionAnswer = ingredientIds.slice();
        recordAnswer(game, player, ingredientIds);
        socket.emit("potion:answer_result", { ingredientIds: player.potionAnswer });
    });

    socket.on("cloak:answer", ({ zone } = {}) => {
        if (!socket.gameId || !Number.isInteger(zone) || zone < 0 || zone > 3) return;
        const game = games.get(socket.gameId);
        if (game?.answerReveal) return;
        if (!game || game.status !== "playing" || game.currentScene?.id !== "invisibility-cloak" ||
            !game.sceneTimer || Date.now() >= game.sceneTimer.endsAt) return;
        const player = [...game.players.values()].find(p => p.socketId === socket.id);
        if (!player) return;
        const previousCorrect = player.cloakAnswer === invisibilityCloak.correctZone;
        const nextCorrect = zone === invisibilityCloak.correctZone;
        if (previousCorrect !== nextCorrect) player.score += nextCorrect ? invisibilityCloak.points : -invisibilityCloak.points;
        player.cloakAnswer = zone;
        recordAnswer(game, player, nextCorrect);
        socket.emit("cloak:answer_result", { zone });
    });

    socket.on("admin:next_scene", ({ sceneId } = {}, reply) => {
        if (typeof reply !== "function") return;
        const game = games.get(socket.gameId);
        if (!socket.isAdmin || game?.adminSocketId !== socket.id || game.gameType === "classic") {
            return reply({ message: "Переход доступен ведущему Багвартса." });
        }
        if (game.status !== "playing" || !game.currentScene) {
            return reply({ message: "Переход доступен во время игры." });
        }
        if (game.currentScene.id !== sceneId) {
            return reply({ message: "Сцена уже сменилась. Проверьте текущую сцену." });
        }
        if (game.sceneTimerTimeout) clearTimeout(game.sceneTimerTimeout);
        game.sceneTimerTimeout = null;
        game.sceneTimer = null;
        moveToNextScene(game);
        reply({});
    });

    // Direct scene selection for the authenticated admin socket.
    socket.on("admin:jump_scene", ({ sceneId } = {}) => {
        if (!socket.isAdmin || !socket.gameId) return;
        const game = games.get(socket.gameId);
        if (game?.gameType === "classic") return;
        if (!game || game.adminSocketId !== socket.id || game.status !== "playing") return;
        const scene = storyPhasesById.get(sceneId);
        if (!scene) return;
        startStoryPhase(game, scene);
        socket.emit("admin:jump_scene_result", { sceneId });
    });

    // ==================================================
    // ADMIN: PAUSE / RESUME GAME
    // ==================================================

    socket.on(
        "admin:pause_game",
        () => {

            // ------------------------------------------
            // Проверяем администратора
            // ------------------------------------------

            if (!socket.isAdmin) {

                console.log(
                    "Попытка поставить игру на паузу " +
                    "не администратором"
                );

                return;
            }


            // ------------------------------------------
            // Проверяем gameId
            // ------------------------------------------

            if (!socket.gameId) {
                return;
            }


            const game =
                games.get(
                    socket.gameId
                );


            if (!game) {
                return;
            }


            // ------------------------------------------
            // PLAYING -> PAUSED
            // ------------------------------------------

            if (game.status === "playing") {

                const success =
                    pauseGame(game);

                if (!success) {
                    return;
                }

                socket.emit(
                    "admin:pause_changed",
                    {
                        paused: true
                    }
                );

                return;
            }


            // ------------------------------------------
            // PAUSED -> PLAYING
            // ------------------------------------------

            if (game.status === "paused") {

                const success =
                    resumeGame(game);

                if (!success) {
                    return;
                }

                socket.emit(
                    "admin:pause_changed",
                    {
                        paused: false
                    }
                );

                return;
            }


            // ------------------------------------------
            // Нельзя ставить lobby на паузу
            // ------------------------------------------

            socket.emit(
                "admin:pause_error",
                {
                    message:
                        "Поставить на паузу можно только запущенную игру."
                }
            );

        }
    );
// ==================================================
// ADMIN: KICK PLAYER
// ==================================================

socket.on("admin:set_player_house", (payload, acknowledge) => {
    if (typeof acknowledge !== "function") return;
    const { playerId, house } = payload ?? {};
    const game = games.get(socket.gameId);
    if (!game || !socket.isAdmin || game.adminSocketId !== socket.id || game.gameType === "classic") {
        return acknowledge({ error: "Сменить факультет может только администратор Багвартса." });
    }
    if (game.status !== "lobby") {
        return acknowledge({ error: "Факультет можно сменить только до запуска игры." });
    }
    const player = game.players.get(playerId);
    if (!player || !HOUSES.some(entry => entry.id === house)) {
        return acknowledge({ error: "Игрок или факультет не найден." });
    }

    if (player.house !== house) {
        player.house = house;
        if (player.socketId) io.to(player.socketId).emit("player:house_changed", { house });
        broadcastLobbyUpdate(game);
    }
    acknowledge({});
});

socket.on(
    "admin:kick_player",
    ({ playerId }) => {

        // Проверяем, что запрос отправил администратор

        if (!socket.isAdmin) {

            console.log(
                "Попытка выгнать игрока не администратором"
            );

            return;
        }


        // Проверяем наличие игры

        if (!socket.gameId) {
            return;
        }


        const game =
            games.get(
                socket.gameId
            );


        if (!game) {
            return;
        }


        // Игрока можно выгнать только из lobby

        if (game.status !== "lobby") {

            socket.emit(
                "admin:kick_error",
                {
                    message:
                        "Игроков можно выгонять только до начала игры."
                }
            );

            return;
        }


        // Ищем игрока

        const player =
            game.players.get(
                playerId
            );


        if (!player) {

            socket.emit(
                "admin:kick_error",
                {
                    message:
                        "Игрок не найден."
                }
            );

            return;
        }


        console.log(
            `Администратор выгоняет игрока ${player.nickname}`
        );


        player.kicked = true;

        game.kickedPlayers.add(
            playerId
        );

        const playerSocket =
    io.sockets.sockets.get(
        player.socketId
    );


        // Сначала сообщаем игроку,
        // что его удалили

        if (playerSocket) {

            playerSocket.emit(
                "player:kicked",
                {
                    message:
                        "Вы были удалены из игры администратором."
                }
            );


            // Убираем его из комнаты

            playerSocket.leave(
                `game_${game.id}`
            );


            // Удаляем ссылку на игру

            playerSocket.gameId =
                null;

        }


        // Удаляем игрока из игры

        game.players.delete(
            playerId
        );


        // Обновляем lobby

        broadcastLobbyUpdate(
            game
        );

    }
);


    // ==================================================
    // DISCONNECT
    // ==================================================

    socket.on(
        "disconnect",
        () => {
    
            console.log(
                "Отключение:",
                socket.id
            );
    
    
            if (!socket.gameId) {
                return;
            }
    
    
            const game =
                games.get(
                    socket.gameId
                );
    
    
            if (!game) {
                return;
            }
    
    
            const player =
                [...game.players.values()]
                    .find(
                        player =>
                            player.socketId ===
                            socket.id
                    );
    
    
            if (player) {
    
                console.log(
                    `Игрок ${player.nickname} отключился, ` +
                    `но остаётся в игре`
                );
    
            }
    
        }
    );
});


// --------------------------------------------------
// START SERVER
// --------------------------------------------------

server.listen(
    PORT,
    () => {

        console.log(`Сервер запущен на порту ${PORT}`);

    }
);
