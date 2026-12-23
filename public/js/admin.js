const socket = io();

console.log(
    "admin.js загружен"
);


// ==================================================
// ELEMENTS
// ==================================================
const lobbyLink =
    document.getElementById(
        "lobbyLink"
    );

const copyLobbyLinkButton =
    document.getElementById(
        "copyLobbyLinkButton"
    );

const copyStatus =
    document.getElementById(
        "copyStatus"
    );

const createGameSection =
    document.getElementById(
        "createGameSection"
    );

const gameSection =
    document.getElementById(
        "gameSection"
    );


const createGameButton =
    document.getElementById(
        "createGameButton"
    );

const startGameButton =
    document.getElementById(
        "startGameButton"
    );
const pauseGameButton =
    document.getElementById(
        "pauseGameButton"
    );

const gameCodeElement =
    document.getElementById(
        "gameCode"
    );

const playerCountElement =
    document.getElementById(
        "playerCount"
    );


const HOUSE_NAMES = {
    gryffindor: "🦁 Гриффиндев",
    slytherin: "🐍 Фичерин",
    ravenclaw: "🦅 Кодтевран",
    hufflepuff: "🦡 Пуффентест"
};
const houseCounts = Object.fromEntries(
    Object.keys(HOUSE_NAMES).map(id => [id, document.getElementById(id + "Count")])
);

const CLASSIC_TEAM_NAMES = {
    strategist: "📋 Стратеги",
    joker: "🎭 Шутники",
    critic: "🔎 Критики"
};
const classicCounts = Object.fromEntries(Object.keys(CLASSIC_TEAM_NAMES).map(id => [id, document.getElementById(id + "Count")]));
let currentAdminGameType = "harry-potter";
function showGameTeamCards(gameType) {
    currentAdminGameType = gameType === "classic" ? "classic" : "harry-potter";
    document.getElementById("houseTeamCards").classList.toggle("hidden", currentAdminGameType === "classic");
    document.getElementById("classicTeamCards").classList.toggle("hidden", currentAdminGameType !== "classic");
    document.getElementById("devScenePanel")?.classList.toggle("hidden", currentAdminGameType === "classic");
}

const playerList =
    document.getElementById(
        "playerList"
    );

const adminStatus =
    document.getElementById(
        "adminStatus"
    );


const ADMIN_SESSION_KEY = "testingBday_adminSession";
const RESULTS_KEY = "testingBday_lastBugwartsResults";
let lastResults;

function showResultsExport(snapshot, saved) {
    if (!snapshot?.gameId || !Array.isArray(snapshot.results) || !snapshot.houseScores) return;
    lastResults = snapshot;
    document.getElementById("resultsTitle").textContent =
        `Итоги Багвартса · ${snapshot.gameId} · Игроков: ${snapshot.results.length}`;
    document.getElementById("resultsStorage").textContent = saved
        ? "В этом браузере хранятся итоги последнего турнира. Скачайте их до следующего награждения."
        : "Браузер не сохранил итоги. Скачайте файл до закрытия страницы.";
    document.getElementById("resultsExport").classList.remove("hidden");
}

try {
    showResultsExport(JSON.parse(localStorage.getItem(RESULTS_KEY)), true);
} catch (error) {
    console.warn("Не удалось прочитать итоги", error);
}

function saveTournamentResults(data) {
    if (currentAdminGameType === "classic" || !data?.houseScores || !Array.isArray(data.results)) return;
    const snapshot = { gameId: gameCodeElement.textContent, results: data.results, houseScores: data.houseScores };
    try {
        localStorage.setItem(RESULTS_KEY, JSON.stringify(snapshot));
    } catch {
        showResultsExport(snapshot, false);
        return;
    }
    showResultsExport(snapshot, true);
}

function csvCell(value) {
    if (typeof value === "number") return String(value);
    // Keep player-supplied names from becoming spreadsheet formulas.
    const text = String(value).replace(/[\r\n\t]/g, " ").replace(/^\s*[=+@-]/, "'$&");
    return '"' + text.replaceAll('"', '""') + '"';
}

function tournamentCsv({ gameId, results, houseScores }) {
    const rows = [["Игра", "Факультет", "Очки факультета", "Место в факультете", "Никнейм", "Очки игрока", "Топ-3", "Безошибочных испытаний", "Суммарное время с учётом пропусков (мс)"]];
    const houses = Object.keys(HOUSE_NAMES).sort((a, b) => houseScores[b] - houseScores[a]);
    for (const id of houses) {
        const team = [gameId, HOUSE_NAMES[id].split(" ").slice(1).join(" "), houseScores[id] ?? 0];
        const players = results.filter(p => p.house === id);
        if (!players.length) rows.push([...team, "", "", "", "", "", ""]);
        players.forEach((player, index) => {
            rows.push([...team, index + 1, player.nickname, player.score, index < 3 ? "Да" : "",
                player.perfectRounds ?? "", player.answerTimeMs ?? ""]);
        });
    }
    return "\uFEFF" + rows.map(row => row.map(csvCell).join(";")).join("\r\n");
}

document.getElementById("downloadResults").addEventListener("click", () => {
    if (!lastResults) return;
    const file = new Blob([tournamentCsv(lastResults)], { type: "text/csv;charset=utf-8" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    link.download = `Bugwarts-${lastResults.gameId}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
});
const scenePanel = document.getElementById("devScenePanel");
const currentSceneLabel = document.getElementById("adminCurrentScene");
const nextSceneButton = document.getElementById("nextSceneButton");
let adminSceneId = null;

function updateSceneControls(scene, status) {
    adminSceneId = scene?.id ?? null;
    scenePanel.disabled = status !== "playing" || !adminSceneId;
    const story = scene?.storyScene;
    currentSceneLabel.textContent = story ? "Сцена " + story.number + " / " + story.total + " · " + story.title
        : scene?.title || "";
    nextSceneButton.textContent = story?.final ? "Завершить игру"
        : story?.continues ? "Следующий этап" : "Следующая сцена";
}

const backToGames = document.getElementById("backToGames");
const openObserver = document.getElementById("openObserver");
openObserver.addEventListener("click", () => {
    const url = new URL("/", location.origin);
    url.searchParams.set("game", gameCodeElement.textContent);
    url.searchParams.set("observer", "1");
    window.open(url, "_blank", "noopener");
});

function showAdminGame(gameId, status = "lobby", gameType = "harry-potter") {
    adminGameTypeLabel.textContent = GAME_MODE_LABELS[gameType] || GAME_MODE_LABELS["harry-potter"];
    showGameTeamCards(gameType);
    gameCodeElement.textContent = gameId;
    lobbyLink.value = `${window.location.origin}/?game=${gameId}`;
    createGameSection.classList.add("hidden");
    gameSection.classList.remove("hidden");
    const isLobby = status === "lobby";
    backToGames.dataset.status = status;
    openObserver.classList.toggle("hidden", gameType === "classic");
    const paused = status === "paused";
    startGameButton.disabled = !isLobby;
    backToGames.classList.toggle("hidden", !isLobby && status !== "finished");
    backToGames.textContent = isLobby ? "← Назад к выбору игры" : "＋ Новая игра";
    startGameButton.textContent = isLobby ? "🚀 НАЧАТЬ ИГРУ" : status === "finished" ? "ИГРА ЗАВЕРШЕНА" : "ИГРА ИДЁТ";
    pauseGameButton.classList.toggle("hidden", isLobby || status === "finished");
    pauseGameButton.disabled = isLobby || status === "finished";
    pauseGameButton.dataset.paused = String(paused);
    pauseGameButton.textContent = paused ? "▶ ПРОДОЛЖИТЬ" : "⏸ ПАУЗА";
    adminStatus.textContent = isLobby ? "Ожидаем игроков..." :
        paused ? "⏸ ИГРА НА ПАУЗЕ" :
        status === "finished" ? "Игра завершена" : "🚀 ИГРА ЗАПУЩЕНА";
}
socket.on("connect", () => {
    const saved = localStorage.getItem(ADMIN_SESSION_KEY);
    if (!saved) return;
    try {
        const session = JSON.parse(saved);
        if (session.gameId && session.adminToken) socket.emit("admin:restore_game", session);
    } catch { localStorage.removeItem(ADMIN_SESSION_KEY); }
});
socket.on("admin:game_restored", ({ gameId, status, gameType, scene, storyNavigation, tournamentResults }) => {
    populateSceneSelect(storyNavigation);
    showAdminGame(gameId, status, gameType);
    saveTournamentResults(tournamentResults);
    updateSceneControls(scene, status);
});
socket.on("disconnect", () => { scenePanel.disabled = true; });
socket.on("game:finished", (results) => {
    saveTournamentResults(results);
    updateSceneControls(null, "finished");
    showAdminGame(gameCodeElement.textContent, "finished", currentAdminGameType);
});
nextSceneButton.addEventListener("click", () => {
    nextSceneButton.disabled = true;
    socket.timeout(5000).emit("admin:next_scene", { sceneId: adminSceneId }, (error, result) => {
        nextSceneButton.disabled = false;
        document.getElementById("devSceneStatus").textContent =
            error ? "Сервер не ответил. Проверьте текущую сцену." : (result?.message || "");
    });
});
function showGameMenu() {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    createGameSection.classList.remove("hidden");
    gameSection.classList.add("hidden");
    createGameButton.disabled = false;
    createClassicGameButton.disabled = false;
    gameCodeElement.textContent = "";
    lobbyLink.value = "";
    copyStatus.textContent = "";
    document.getElementById("devSceneStatus").textContent = "";
    updateSceneControls(null, "lobby");
    createGameButton.focus();
}

backToGames.addEventListener("click", () => {
    if (backToGames.classList.contains("hidden")) return;
    if (backToGames.dataset.status === "lobby" && playerList.childElementCount &&
        !confirm("В лобби уже есть игроки. После выхода им понадобится новая ссылка. Выйти из лобби?")) return;
    // A fresh socket leaves the old room, keeping its events out of the next game.
    socket.disconnect();
    showGameMenu();
    socket.connect();
});

socket.on("admin:restore_error", ({ message }) => {
    showGameMenu();
    console.warn(message);
});

// ==================================================
// CREATE GAME
// ==================================================

const createClassicGameButton = document.getElementById("createClassicGameButton");
const adminGameTypeLabel = document.getElementById("adminGameTypeLabel");
const GAME_MODE_LABELS = {
    classic: "🚀 Star Test Quest",
    "harry-potter": "⚡ Гаррет Поттерн Поттер: Битва за Новый год"
};
function createGameOfType(gameType) {
    createGameButton.disabled = true;
    createClassicGameButton.disabled = true;
    socket.emit("admin:create_game", { gameType });
}
createGameButton.addEventListener("click", () => createGameOfType("harry-potter"));
createClassicGameButton.addEventListener("click", () => createGameOfType("classic"));

// ==================================================
// GAME CREATED
// ==================================================

socket.on("admin:game_created", ({ gameId, gameType, adminToken, storyNavigation }) => {
    populateSceneSelect(storyNavigation);
    localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify({ gameId, adminToken }));
    showAdminGame(gameId, "lobby", gameType);
    renderLobby({ players: [], status: "lobby" });
});

// ==================================================
// LOBBY UPDATE
// ==================================================

socket.on("lobby:update", renderLobby);
function renderLobby({ players, gameType, status }) {
    if (gameType) showGameTeamCards(gameType);
    playerCountElement.textContent = players.length;
    const counts = Object.fromEntries(Object.keys(HOUSE_NAMES).map(id => [id, 0]));
    const teamCounts = Object.fromEntries(Object.keys(CLASSIC_TEAM_NAMES).map(id => [id, 0]));
    playerList.replaceChildren();
    for (const player of players) {
        if (player.house in counts) counts[player.house]++;
        if (player.team in teamCounts) teamCounts[player.team]++;
        const row = document.createElement("div");
        row.className = "player-row";
        const name = document.createElement("span");
        name.className = "player-name";
        name.textContent = player.nickname;
        const house = document.createElement("span");
        house.className = "player-team";
        house.textContent = currentAdminGameType === "classic"
            ? (CLASSIC_TEAM_NAMES[player.team] || "Не распределён")
            : (HOUSE_NAMES[player.house] || "Не распределён");
        const kick = document.createElement("button");
        kick.className = "kick-button";
        kick.textContent = "ВЫГНАТЬ";
        kick.addEventListener("click", () => {
            if (confirm(`Выгнать игрока "${player.nickname}"?`)) {
                socket.emit("admin:kick_player", { playerId: player.id });
            }
        });
        row.append(name, house, kick);
        if (status === "lobby" && currentAdminGameType !== "classic") {
            const select = document.createElement("select");
            select.className = "player-team";
            select.setAttribute("aria-label", `Факультет игрока ${player.nickname}`);
            for (const [id, label] of Object.entries(HOUSE_NAMES)) {
                select.add(new Option(label, id));
            }
            select.value = player.house;
            select.addEventListener("change", () => {
                select.disabled = true;
                socket.timeout(5000).emit("admin:set_player_house", {
                    playerId: player.id,
                    house: select.value
                }, (timeout, response) => {
                    select.disabled = false;
                    if (timeout || response?.error) {
                        select.value = player.house;
                        if (select.isConnected) {
                            alert(response?.error || "Не удалось подтвердить смену факультета. Обновите админку.");
                        }
                    }
                });
            });
            house.replaceWith(select);
        }
        playerList.appendChild(row);
    }
    for (const [id, el] of Object.entries(houseCounts)) {
        if (el) el.textContent = counts[id];
    }
    for (const [id, el] of Object.entries(classicCounts)) {
        if (el) el.textContent = teamCounts[id];
    }
    if (status !== "lobby") return;
    startGameButton.disabled = players.length === 0 || players.some(player => currentAdminGameType === "classic" ? !player.team : !player.house);
    adminStatus.textContent = players.length
        ? "Факультеты распределены. Можно начинать!"
        : "Ожидаем игроков...";
}

// ==================================================
// START GAME
// ==================================================

const startGameDialog = document.getElementById("startGameDialog");
startGameButton.addEventListener("click", () => {
    startGameDialog.returnValue = "";
    startGameDialog.showModal();
});
startGameDialog.addEventListener("close", () => {
    if (startGameDialog.returnValue !== "start" || startGameButton.disabled) return;
    if (!socket.connected) {
        adminStatus.textContent = "Нет связи с сервером. Дождись переподключения.";
        return;
    }
    startGameButton.disabled = true;
    startGameButton.textContent = "ЗАПУСК ИГРЫ...";
    backToGames.classList.add("hidden");
    socket.emit("admin:start_game");
});


// ==================================================
// START ERROR
// ==================================================

socket.on(
    "admin:start_error",
    ({ message }) => {
        backToGames.classList.remove("hidden");

        console.error(
            message
        );


        adminStatus.textContent =
            message;


        startGameButton.disabled =
            false;


        startGameButton.textContent =
            "🚀 НАЧАТЬ ИГРУ";

    }
);


// ==================================================
// GAME STARTED
// ==================================================

socket.on(
    "game:started",
    ({ scene }) => {
        backToGames.classList.add("hidden");
        if (scene?.tournamentResults) saveTournamentResults(scene.tournamentResults);
        updateSceneControls(scene, "playing");

        console.log(
            "Игра началась!",
            scene
        );


        adminStatus.textContent =
            "🚀 ИГРА ЗАПУЩЕНА";


        startGameButton.textContent =
            "ИГРА ИДЁТ";


        startGameButton.disabled =
            true;


        pauseGameButton.classList.remove(
            "hidden"
        );


        pauseGameButton.disabled =
            false;


        pauseGameButton.textContent =
            "⏸ ПАУЗА";

    }
);

// ==================================================
// PAUSE / RESUME GAME
// ==================================================

pauseGameButton.addEventListener(
    "click",
    () => {

        const isPaused =
            pauseGameButton.dataset.paused === "true";


        const message =
            isPaused
                ? "Продолжить игру?"
                : "Поставить игру на паузу?";


        const confirmed =
            confirm(message);


        if (!confirmed) {
            return;
        }


        pauseGameButton.disabled =
            true;


        socket.emit(
            "admin:pause_game"
        );

    }
);

socket.on(
    "admin:pause_changed",
    ({ paused }) => {
        scenePanel.disabled = paused || !adminSceneId;

        pauseGameButton.disabled =
            false;


        pauseGameButton.dataset.paused =
            String(paused);


        if (paused) {

            pauseGameButton.textContent =
                "▶ ПРОДОЛЖИТЬ";


            adminStatus.textContent =
                "⏸ ИГРА НА ПАУЗЕ";

        } else {

            pauseGameButton.textContent =
                "⏸ ПАУЗА";


            adminStatus.textContent =
                "🚀 ИГРА ПРОДОЛЖАЕТСЯ";

        }

    }
);

socket.on(
    "admin:pause_error",
    ({ message }) => {

        console.error(
            message
        );


        pauseGameButton.disabled =
            false;


        adminStatus.textContent =
            message;

    }
);

// ==================================================
// HTML ESCAPE
// ==================================================

function escapeHtml(text) {

    const div =
        document.createElement(
            "div"
        );

    div.textContent =
        text;

    return div.innerHTML;

};

copyLobbyLinkButton.addEventListener(
    "click",
    async () => {

        try {

            await navigator.clipboard.writeText(
                lobbyLink.value
            );


            copyStatus.textContent =
                "✓ Ссылка скопирована";


            setTimeout(
                () => {

                    copyStatus.textContent =
                        "";

                },
                2000
            );

        } catch (error) {

            console.error(
                "Не удалось скопировать ссылку:",
                error
            );


            lobbyLink.select();

            document.execCommand(
                "copy"
            );


            copyStatus.textContent =
                "✓ Ссылка скопирована";

        }

    }
);
function populateSceneSelect(phases = []) {
    const select = document.getElementById("devSceneSelect");
    const shortcuts = document.getElementById("quickGames");
    shortcuts.replaceChildren();
    select.replaceChildren();
    let group;
    let number;
    for (const phase of phases) {
        const scene = phase.storyScene;
        if (scene.number !== number) {
            number = scene.number;
            group = document.createElement("optgroup");
            group.label = "Сцена " + number + " · " + scene.title;
            select.appendChild(group);
        }
        group.appendChild(new Option(phase.title, phase.id));
        if (phase.id.startsWith("novel-")) continue;
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.sceneId = phase.id;
        button.style.padding = "10px";
        button.textContent = `${shortcuts.childElementCount + 1}. ${phase.title}`;
        button.addEventListener("click", () => jumpToScene(phase.id));
        shortcuts.appendChild(button);
    }
}

function jumpToScene(sceneId) {
    document.getElementById("devSceneSelect").value = sceneId;
    document.getElementById("devSceneStatus").textContent = "Переключаем сцену...";
    socket.emit("admin:jump_scene", { sceneId });
}
document.getElementById("devSceneJump").addEventListener("click", () => {
    jumpToScene(document.getElementById("devSceneSelect").value);
});
document.getElementById("devPotionIntro").addEventListener("click", () => jumpToScene("novel-12"));
socket.on("admin:jump_scene_result", ({ sceneId }) => {
    const status = document.getElementById("devSceneStatus");
    const select = document.getElementById("devSceneSelect");
    select.value = sceneId;
    if (status) status.textContent = "Текущий этап: " + (select.selectedOptions[0]?.textContent || sceneId);
});
