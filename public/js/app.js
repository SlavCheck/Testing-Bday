const params = new URLSearchParams(location.search);
const gameId = params.get("game")?.trim().toUpperCase();
const observing = params.get("observer") === "1";
function observerAuth(done) {
    let session;
    try { session = JSON.parse(localStorage.getItem("testingBday_adminSession")); }
    catch { /* The server will reject a missing session. */ }
    done({ observer: true, gameId, adminToken: session?.gameId === gameId ? session?.adminToken : null });
}
const socket = observing ? io({ auth: observerAuth }) : io();

// ==================================================
// VOICE
// ==================================================
let voiceEnabled = bugwartsFx.levels.voice > 0;
let currentScene = null;
let currentVoice = null;
const treeAnnouncementQueue = [];
let treeAnnouncementAudio = null;
let isGamePaused = false;

const MUSIC_BY_SCREEN = {
    1: "welcome", 2: "welcome", 3: "welcome", 4: "mystery",
    5: "mystery", 6: "mystery", 7: "discovery", 8: "discovery",
    9: "mystery", 10: "discovery", 11: "mystery", 12: "laboratory",
    13: "laboratory", 14: "laboratory", 15: "laboratory",
    16: "mystery", 17: "discovery", 18: "triumph"
};
const MUSIC_BY_SCENE = {
    "novel-3-after": "mystery",
    "snitch-theft": "verdict",
    "snitch-flight": "chase",
    "garland-fire": "spell",
    "invisibility-cloak": "cloak-nocturne",
    "potion-recipe": "puzzle",
    "potion-negative-test": "puzzle",
    "tree-spell": "spell"
};

let musicEnabled = bugwartsFx.levels.music > 0;
let musicTrack = null;
let musicContext = null;
let musicGain = null;
let musicSource = null;
let musicOffset = 0;
let musicStartedAt = 0;
let musicGeneration = 0;
let sortingChord = null;
const musicBuffers = new Map();

function pauseBackgroundMusic() {
    stopSortingChord();
    musicGeneration++;
    if (!musicSource) return;
    musicOffset = (musicOffset + musicContext.currentTime - musicStartedAt) % musicSource.buffer.duration;
    musicSource.stop();
    musicSource.disconnect();
    musicSource = null;
}

function loadMusicBuffer(track) {
    if (!musicBuffers.has(track)) {
        const pending = fetch("/assets/sounds/bugwarts-music/" + track + ".wav")
            .then(response => {
                if (!response.ok) throw new Error("HTTP " + response.status);
                return response.arrayBuffer();
            })
            .then(bytes => musicContext.decodeAudioData(bytes))
            .catch(error => {
                musicBuffers.delete(track);
                throw error;
            });
        musicBuffers.set(track, pending);
    }
    return musicBuffers.get(track);
}

async function playBackgroundMusic() {
    if (!musicEnabled || isGamePaused || !musicTrack || !musicContext || musicSource) return;
    const generation = musicGeneration;
    try {
        await musicContext.resume();
        if (generation !== musicGeneration) return;
        const buffer = await loadMusicBuffer(musicTrack);
        if (generation !== musicGeneration || musicSource) return;
        const source = musicContext.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
        source.connect(musicGain);
        musicStartedAt = musicContext.currentTime;
        source.start(0, musicOffset);
        musicSource = source;
    } catch (error) {
        if (error.name !== "NotAllowedError" && error.name !== "AbortError") {
            console.warn("Не удалось запустить музыку:", error);
        }
    }
}

function setBackgroundMusic(track) {
    if (musicTrack !== track) {
        pauseBackgroundMusic();
        musicTrack = track;
        musicOffset = 0;
    }
    playBackgroundMusic();
}

function updateScenePresentation(scene) {
    stopSortingEffect();
    const trackId = scene?.type === "tree_recovery" ? "tree-spell" : scene?.id;
    setBackgroundMusic(MUSIC_BY_SCENE[trackId] ?? MUSIC_BY_SCREEN[scene?.screen?.number] ?? null);
    const indicator = document.getElementById("miniGameSceneNumber");
    indicator.textContent = formatStoryScene(scene?.storyScene);
    indicator.classList.toggle("hidden", !scene?.storyScene);
}

function enableMusicOnGesture() {
    if (!window.AudioContext) return;
    if (!musicContext) {
        musicContext = new AudioContext();
        musicGain = musicContext.createGain();
        musicGain.gain.value = .088 * bugwartsFx.levels.music;
        musicGain.connect(musicContext.destination);
    }
    if (musicContext.state === "suspended") musicContext.resume().catch(console.warn);
    playBackgroundMusic();
}
document.getElementById("audioMixer").addEventListener("volumechange", () => {
    const musicOn = bugwartsFx.levels.music > 0;
    if (musicOn !== musicEnabled) {
        musicEnabled = musicOn;
        if (musicEnabled) playBackgroundMusic();
        else pauseBackgroundMusic();
    }
    const voiceOn = bugwartsFx.levels.voice > 0;
    if (voiceOn !== voiceEnabled) {
        voiceEnabled = voiceOn;
        applyVoiceSetting();
    }
    if (!musicContext) return;
    musicGain.gain.setTargetAtTime(.088 * bugwartsFx.levels.music, musicContext.currentTime, .02);
    sortingChord?.gain.setTargetAtTime(bugwartsFx.levels.music * 4, musicContext.currentTime, .02);
});
document.addEventListener("click", enableMusicOnGesture);
socket.on("disconnect", () => {
    pauseBackgroundMusic();
    bugwartsFx.clear();
});
setBackgroundMusic("welcome");

let bugSearchState = {
    mistakes: 0,
    found: 0,
    finished: false,
    cards: []
};

function playVoice(src) {

    // Всегда сначала останавливаем предыдущую озвучку
    stopVoice();

    // Озвучка выключена
    if (!voiceEnabled) {
        return;
    }

    // У сцены нет озвучки
    if (!src) {
        return;
    }

    currentVoice =
        new Audio(src);

    bugwartsFx.track(currentVoice, "voice");

    currentVoice.play()
        .catch(error => {

            console.warn(
                "Не удалось запустить озвучку:",
                error
            );

        });
    return currentVoice;
}

// ==================================================
// PLAYER ID
// ==================================================

let playerId;
let savedNickname;
let isRestoringGame = false;
let isRestoredSession = false;

function createPlayerId() {
    return globalThis.crypto?.randomUUID?.() ??
        `player-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const tabId = createPlayerId();
const sessionLifetime = 24 * 60 * 60 * 1000;
let joinedThisTab = false;

function readPlayerSession() {
    if (!gameId) return null;
    const raw = localStorage.getItem(playerKey);
    if (!raw) return null;
    try {
        const session = JSON.parse(raw);
        if (typeof session?.id === "string" && session.id && session.expiresAt > Date.now()) return session;
    } catch { /* Discard malformed records. */ }
    localStorage.removeItem(playerKey);
    return null;
}

function savePlayerSession(nickname) {
    localStorage.setItem(playerKey, JSON.stringify({
        id: playerId, nickname, owner: tabId, expiresAt: Date.now() + sessionLifetime
    }));
}

function rememberPlayer(nickname) {
    joinedThisTab = true;
    savedNickname = nickname;
    savePlayerSession(nickname);
}

function forgetPlayer() {
    if (readPlayerSession()?.id === playerId) localStorage.removeItem(playerKey);
    joinedThisTab = false;
    savedNickname = null;
    playerId = createPlayerId();
    isRestoringGame = false;
    isRestoredSession = false;
}

console.log("app.js загружен");

document.addEventListener(
    "click",
    (event) => {

        // При восстановлении игры приветственная
        // озвучка больше не должна запускаться.
        if (isRestoredSession || event.target.closest("#audioMixer, #mixerToggle") || joinScreen.classList.contains("hidden")) {
            return;
        }

        if (!welcomeVoice) {
            return;
        }

        if (!voiceEnabled) {
            return;
        }

        welcomeVoice.play()
            .catch(
                error => {
                    console.log(
                        "Не удалось запустить озвучку:",
                        error
                    );
                }
            );

    },
    {
        once: true
    }
);

// ==================================================
// ELEMENTS
// ==================================================
const resultsScreen =
    document.getElementById("resultsScreen");

const resultsList =
    document.getElementById("resultsList");

const sceneTimer =
    document.getElementById("sceneTimer");

const dialoguePanel =
    document.getElementById("dialoguePanel");

const bugSearch =
    document.getElementById("bugSearch");

const bugCards =
    document.getElementById("bugCards");

const bugSearchTitle =
    document.getElementById("bugSearchTitle");

const bugSearchTimer =
    document.getElementById("bugSearchTimer");

const bugSearchStatus =
    document.getElementById("bugSearchStatus");

const sceneTransition =
    document.getElementById(
        "sceneTransition"
    );

const charactersLayer =
    document.getElementById(
        "charactersLayer"
    );

const sceneTransitionTitle =
    document.getElementById(
        "sceneTransitionTitle"
    );

const sceneTransitionText =
    document.getElementById(
        "sceneTransitionText"
    );

const sceneTransitionNext =
    document.getElementById(
        "sceneTransitionNext"
    );

const welcomeVoice =
    document.getElementById(
        "welcomeVoice"
    );
if (welcomeVoice) {
    welcomeVoice.src = "/assets/sounds/bugwarts-voice/welcome.mp3";
    bugwartsFx.track(welcomeVoice, "voice");
}

const teamVoice =
    document.getElementById(
        "teamVoice"
    );

const kickedScreen =
    document.getElementById(
        "kickedScreen"
    );

const kickedMessage =
    document.getElementById(
        "kickedMessage"
    );

const returnToStartButton =
    document.getElementById(
        "returnToStartButton"
    );

const joinScreen =
    document.getElementById("joinScreen");

const lobbyScreen =
    document.getElementById("lobbyScreen");

const teamScreen =
    document.getElementById("teamScreen");

const waitingScreen =
    document.getElementById("waitingScreen");

const gameScreen =
    document.getElementById("gameScreen");

const gameBackground =
    document.getElementById(
        "gameBackground"
    );

const dialogueText =
    document.getElementById(
        "dialogueText"
    );

const choiceButtons =
    document.getElementById(
        "choiceButtons"
    );

const nicknameInput =
    document.getElementById("nickname");

const joinButton =
    document.getElementById("joinButton");

const errorElement =
    document.getElementById("error");

const playerNickname =
    document.getElementById("playerNickname");

const lobbyPlayerCount =
    document.getElementById("lobbyPlayerCount");

const teamStatus =
    document.getElementById("teamStatus");


const HOUSE_NAMES = {
    gryffindor: "Гриффиндев",
    slytherin: "Фичерин",
    ravenclaw: "Кодтевран",
    hufflepuff: "Пуффентест"
};
const HOUSE_CRESTS = {
    gryffindor: "GryffinDev.png",
    slytherin: "Featurin.png",
    ravenclaw: "CodeTevran.png",
    hufflepuff: "PuffenTest.png"
};
const HOUSE_MOTTOS = {
    gryffindor: "Твой девиз «Кто не рискует, тот не деплоит!»",
    ravenclaw: "Твой девиз «Знание — сила, автоматизация — магия!»",
    hufflepuff: "Твой девиз «Терпение и труд все баги найдут!»",
    slytherin: "Твой девиз «Это не баг. Это фича!»"
};
const CLASSIC_TEAM_NAMES = {
    strategist: "📋 Стратеги",
    joker: "🎭 Шутники",
    critic: "🔎 Критики"
};
function showAssignedGroup(house, team, gameType) {
    stopSortingEffect();
    const isClassic = gameType === "classic" || (!house && team in CLASSIC_TEAM_NAMES);
    const heading = document.getElementById("assignmentHeading");
    if (heading) heading.textContent = isClassic ? "Твоя команда определена!" : "Твой факультет определён!";
    const motto = document.getElementById("houseMotto");
    const houseName = Object.hasOwn(HOUSE_NAMES, house) ? HOUSE_NAMES[house] : "";
    if (motto) motto.textContent = isClassic ? "" : houseName
        ? `Твой факультет: ${houseName}! ${HOUSE_MOTTOS[house]}`
        : "Ожидаем распределения...";
    waitingScreen?.classList.toggle("bugwarts-classic-waiting", isClassic);
    waitingScreen.dataset.house = !isClassic && Object.hasOwn(HOUSE_MOTTOS, house) ? house : "";
    const crest = document.getElementById("assignedHouseCrest");
    const crestFile = waitingScreen.dataset.house && HOUSE_CRESTS[house];
    crest.classList.toggle("hidden", !crestFile);
    if (crestFile) {
        crest.src = `/assets/backgrounds/NewYearBG/Faculty/${crestFile}`;
        crest.alt = "Герб факультета " + houseName;
    } else {
        crest.removeAttribute("src");
        crest.alt = "";
    }
    if (selectedTeamText) {
        selectedTeamText.classList.toggle("hidden", !isClassic);
        selectedTeamText.textContent = isClassic
            ? `Твоя команда: ${CLASSIC_TEAM_NAMES[team] || team || "Не определена"}`
            : "";
    }
}

const characterName =
    document.getElementById("characterName");   // <-- добавляем

// ==================================================
// GAME CODE FROM URL
// ==================================================

const playerKey = `starTestQuest_player:${gameId}`;
const observerLobby = document.getElementById("observerLobby");
const observerAudio = document.getElementById("observerAudio");
let observerInLobby = false;
function showObserverWelcomeButton() {
    if (!observerInLobby) return;
    observerAudio.textContent = welcomeVoice.ended ? "Повторить приветствие с озвучкой" : "Начать показ с озвучкой";
    observerAudio.classList.remove("hidden");
}
if (observing) {
    document.body.classList.add("observing");
    observerAudio.addEventListener("click", () => {
        observerAudio.classList.add("hidden");
        const alreadyEnabled = voiceEnabled;
        if (!voiceEnabled) document.getElementById("voiceToggle").click();
        if (observerInLobby) {
            welcomeVoice.currentTime = 0;
            welcomeVoice.play().catch(showObserverWelcomeButton);
        } else if (alreadyEnabled && !isGamePaused && currentScene?.type === "visual_novel" &&
            !document.querySelector("#visualNovel .vn-dialogue").classList.contains("hidden") &&
            (!currentVoice || currentVoice.paused)) playNovelBeatVoice(currentScene);
    });
    welcomeVoice.addEventListener("ended", showObserverWelcomeButton);
    welcomeVoice.addEventListener("pause", showObserverWelcomeButton);
    joinScreen.classList.add("hidden");
    observerLobby.classList.remove("hidden");
    document.title = "Багвартс · Наблюдатель";
    for (const id of ["vnVoteOptions", "snitchFlightArena", "garlandOptions", "cloakSearch",
        "potionIngredients", "potionNegativeOptions", "treeSpellForm", "snitchSuspects"]) {
        document.getElementById(id).inert = true;
    }
    socket.on("observer:error", () => {
        observerInLobby = false;
        welcomeVoice.pause();
        observerAudio.classList.add("hidden");
        observerLobby.classList.remove("hidden");
        document.getElementById("observerStatus").textContent =
            "Нет доступа к игре. Откройте режим наблюдателя из админки в этом же браузере.";
    });
} else {
    initPlayerSession();
}

function initPlayerSession() {
    // Migrate the current tab once when upgrading from tab-only sessions.
    const legacyId = `starTestQuest_playerId:${gameId}`;
    const legacyName = `starTestQuest_nickname:${gameId}`;
    const initialSession = readPlayerSession();
    playerId = initialSession?.id || sessionStorage.getItem(legacyId) || createPlayerId();
    savedNickname = initialSession ? initialSession.nickname : sessionStorage.getItem(legacyName);
    if (gameId && !initialSession && savedNickname) savePlayerSession(savedNickname);
    sessionStorage.removeItem(legacyId);
    sessionStorage.removeItem(legacyName);
    isRestoringGame = Boolean(gameId && playerId && savedNickname);
    isRestoredSession = isRestoringGame;
}

const transferDialog = document.getElementById("sessionTransferred");
transferDialog.addEventListener("cancel", event => event.preventDefault());
document.getElementById("resumeHere").addEventListener("click", () => location.reload());
function showTransferredSession() {
    socket.disconnect();
    isGamePaused = true;
    stopSceneTimer();
    stopSnitchFlight();
    stopVoice();
    welcomeVoice?.pause();
    setBackgroundMusic(null);
    if (!transferDialog.open) transferDialog.showModal();
}
socket.on("player:transferred", showTransferredSession);


console.log(
    "Код игры:",
    gameId
);

// ==================================================
// PAUSE OVERLAY
// ==================================================

let pauseOverlay = null;

function createPauseOverlay() {

    if (pauseOverlay) {
        return;
    }

    pauseOverlay = document.createElement("div");

    pauseOverlay.id = "gamePauseOverlay";

    pauseOverlay.innerHTML = `
        <div class="pause-overlay-content">
            <div class="pause-icon">
                ⏸️
            </div>

            <div class="pause-title">
                ИГРА НА ПАУЗЕ
            </div>

            <div class="pause-text">
                Администратор временно приостановил игру
            </div>

            <div class="pause-waiting">
                Пожалуйста, подождите...
            </div>
        </div>
    `;

    document.body.appendChild(
        pauseOverlay
    );
}


function showGamePause() {

    createPauseOverlay();

    isGamePaused = true;
    bugwartsFx.pause(true);
    pauseBackgroundMusic();

    pauseOverlay.classList.remove(
        "hidden"
    );

    requestAnimationFrame(() => {

        pauseOverlay.classList.add(
            "active"
        );

    });

    // Останавливаем локальный таймер
    pauseSceneTimer();

    // Останавливаем озвучку
    stopVoice();

    // Блокируем игровые кнопки
    if (choiceButtons) {

        choiceButtons
            .querySelectorAll("button")
            .forEach(button => {
                button.disabled = true;
            });

    }

    const bugButtons =
        document.querySelectorAll(
            "#bugButton, #normalButton"
        );

    bugButtons.forEach(button => {
        button.disabled = true;
    });
}


function hideGamePause() {

    createPauseOverlay();

    isGamePaused = false;
    bugwartsFx.pause(false);
    playBackgroundMusic();

    pauseOverlay.classList.remove(
        "active"
    );

    setTimeout(() => {

        if (!isGamePaused) {

            pauseOverlay.classList.add(
                "hidden"
            );

        }

    }, 300);
}

function updateSceneTimer(seconds) {

    if (!sceneTimer) {
        return;
    }

    seconds =
        Math.max(
            0,
            Math.ceil(seconds)
        );

    const minutes =
        Math.floor(seconds / 60);

    const remainingSeconds =
        seconds % 60;

    sceneTimer.textContent =
        `⏱ ${minutes}:${String(
            remainingSeconds
        ).padStart(2, "0")}`;

}
// ==================================================
// ShowTrasitionScene
// ==================================================

function showSceneTransition({
    title = "ВЫБОР СДЕЛАН",
    text = "",
    nextText = ""
} = {}) {

    if (!sceneTransition) {
        return;
    }

    stopVoice();

    sceneTransitionTitle.textContent = title;
    sceneTransitionText.textContent = text;
    sceneTransitionNext.textContent = nextText;

    // Игровую сцену НЕ скрываем.
    // Она остаётся на фоне.

    sceneTransition.classList.remove("hidden");

    // Запускаем визуальный эффект перехода
    requestAnimationFrame(() => {
        sceneTransition.classList.add("active");
    });
}

// ==================================================
// MARK SELECTED BUTTON
// ==================================================
function markSelectedButton(button, containerSelector = null) {

    if (!button) {
        return;
    }

    const container =
        containerSelector
            ? button.closest(containerSelector)
            : button.closest(
                ".choice-buttons, .team-buttons"
            );

    if (!container) {
        return;
    }

    container
        .querySelectorAll("button")
        .forEach(btn => {
            btn.classList.remove("selected");
        });

    button.classList.add("selected");
}

// ==================================================
// HideTrasitionScene
// ==================================================
function hideSceneTransition() {

    if (!sceneTransition) {
        return;
    }

    sceneTransition.classList.remove("active");

    setTimeout(() => {

        sceneTransition.classList.add("hidden");

    }, 600);
}

// ==================================================
// trasitioToScene
// ==================================================
function transitionToScene(callback) {

    if (!sceneTransition) {
        callback();
        return;
    }

    // Показываем затемнение
    sceneTransition.classList.remove("hidden");

    requestAnimationFrame(() => {

        sceneTransition.classList.add("active");

    });

    // Ждём полного затемнения
    setTimeout(() => {

        // Меняем содержимое сцены
        callback();

        // Небольшая пауза,
        // чтобы новая сцена успела отрисоваться
        setTimeout(() => {

            sceneTransition.classList.remove("active");

            // После fade-out полностью убираем overlay
            setTimeout(() => {

                sceneTransition.classList.add("hidden");

            }, 600);

        }, 100);

    }, 600);

}

// ==================================================
// BUG SEARCH IMAGE LIGHTBOX
// ==================================================

let bugSearchLightbox = null;
let bugSearchLightboxImage = null;

function createBugSearchLightbox() {

    // Если уже создан — повторно не создаём
    if (bugSearchLightbox) {
        return;
    }

    bugSearchLightbox =
        document.createElement("div");

    bugSearchLightbox.id =
        "bugSearchImageLightbox";

    bugSearchLightbox.innerHTML = `
        <button
            id="bugSearchImageLightboxClose"
            type="button"
            aria-label="Закрыть"
        >
            ×
        </button>

        <img
            id="bugSearchImageLightboxImage"
            src=""
            alt=""
        >
    `;

    document.body.appendChild(
        bugSearchLightbox
    );

    bugSearchLightboxImage =
        document.getElementById(
            "bugSearchImageLightboxImage"
        );

    const closeButton =
        document.getElementById(
            "bugSearchImageLightboxClose"
        );

    // ------------------------------------------
    // ЗАКРЫТИЕ КНОПКОЙ
    // ------------------------------------------

    closeButton.addEventListener(
        "click",
        (event) => {

            event.stopPropagation();

            closeBugSearchLightbox();

        }
    );

    bugSearchLightboxImage.addEventListener(
        "click",
        (event) => {
            event.stopPropagation();
            closeBugSearchLightbox();
        }
    );
    
    // ------------------------------------------
    // ЗАКРЫТИЕ КЛИКОМ ПО ФОНУ
    // ------------------------------------------

    bugSearchLightbox.addEventListener(
        "click",
        (event) => {

            if (
                event.target === bugSearchLightbox
            ) {

                closeBugSearchLightbox();

            }

        }
    );

}


// Открыть изображение

function openBugSearchLightbox(src, alt = "") {

    createBugSearchLightbox();

    if (!bugSearchLightboxImage) {
        return;
    }

    bugSearchLightboxImage.src =
        src;

    bugSearchLightboxImage.alt =
        alt;

    bugSearchLightbox.classList.add(
        "active"
    );

    // Блокируем прокрутку страницы
    document.body.style.overflow =
        "hidden";
}


// Закрыть изображение

function closeBugSearchLightbox() {

    if (!bugSearchLightbox) {
        return;
    }

    bugSearchLightbox.classList.remove(
        "active"
    );

    document.body.style.overflow =
        "";

}


// ------------------------------------------
// ESC
// ------------------------------------------

document.addEventListener(
    "keydown",
    (event) => {

        if (
            event.key === "Escape" &&
            bugSearchLightbox &&
            bugSearchLightbox.classList.contains("active")
        ) {

            closeBugSearchLightbox();

        }

    }
);

// ==================================================
// RENDER BUG SEARCH
// ==================================================
function renderBugSearchScene(scene, savedState = null) {

    console.log(
        "Запускаем сцену поиска багов:",
        scene
    );

    // Убираем персонажей предыдущей сцены
    if (charactersLayer) {
        charactersLayer.innerHTML = "";
    }
    // ------------------------------------------
    // СОСТОЯНИЕ
    // ------------------------------------------
    bugSearchState = {

        mistakes:
            savedState?.mistakes || 0,
    
        found:
            savedState?.found || 0,
    
        finished:
            savedState?.finished || false,
    
        cards:
            scene.cards || [],
    
        currentIndex:
            savedState?.currentIndex || 0,
    
        scene:
            scene
    
    };


    // ------------------------------------------
    // ПОКАЗЫВАЕМ BUG SEARCH
    // ------------------------------------------

    const bugSearch =
        document.getElementById(
            "bugSearch"
        );


    if (!bugSearch) {

        console.error(
            "Не найден #bugSearch"
        );

        return;
    }


    bugSearch.classList.remove(
        "hidden"
    );


    // ------------------------------------------
    // СКРЫВАЕМ НИЖНЮЮ ПАНЕЛЬ
    // ------------------------------------------

    if (dialoguePanel) {

        dialoguePanel.classList.add(
            "hidden"
        );

    }


    // ------------------------------------------
    // ЭЛЕМЕНТЫ
    // ------------------------------------------

    const image =
        document.getElementById(
            "bugSearchImage"
        );


    const current =
        document.getElementById(
            "bugSearchCurrent"
        );


    const total =
        document.getElementById(
            "bugSearchTotal"
        );


    const status =
        document.getElementById(
            "bugSearchStatus"
        );


    const bugButton =
        document.getElementById(
            "bugButton"
        );


    const normalButton =
        document.getElementById(
            "normalButton"
        );


    // ------------------------------------------
    // КОЛИЧЕСТВО КАРТОЧЕК
    // ------------------------------------------

    if (total) {

        total.textContent =
            bugSearchState.cards.length;

    }


    // ------------------------------------------
    // СТАТУС
    // ------------------------------------------

    if (status) {

        status.textContent =
            "Внимательно осмотри предмет и найди баг.";

    }


    // ------------------------------------------
    // КНОПКИ
    // ------------------------------------------

    bugButton.onclick =
        () => {

            answerBugSearch(
                true
            );

        };


    normalButton.onclick =
        () => {

            answerBugSearch(
                false
            );

        };


    // ------------------------------------------
    // ПОКАЗЫВАЕМ ПЕРВУЮ КАРТИНКУ
    // ------------------------------------------

    showBugSearchCard();


    // ------------------------------------------
    // ОЗВУЧКА
    // ------------------------------------------

    playVoice(
        scene.voice
    );
}

function showBugSearchCard() {

    if (
        bugSearchState.finished
    ) {

        return;
    }


    const cards =
        bugSearchState.cards;


    const index =
        bugSearchState.currentIndex;


    if (
        index >= cards.length
    ) {

        finishBugSearch();

        return;
    }


    const card =
        cards[index];


    const image =
        document.getElementById(
            "bugSearchImage"
        );


    const current =
        document.getElementById(
            "bugSearchCurrent"
        );


    const status =
        document.getElementById(
            "bugSearchStatus"
        );


    const bugButton =
        document.getElementById(
            "bugButton"
        );


    const normalButton =
        document.getElementById(
            "normalButton"
        );


    // ------------------------------------------
    // ОБНОВЛЯЕМ НОМЕР
    // ------------------------------------------

    if (current) {

        current.textContent =
            index + 1;

    }


    // ------------------------------------------
    // БЛОКИРУЕМ КНОПКИ
    // ------------------------------------------

    bugButton.disabled =
        false;

    normalButton.disabled =
        false;


    // ------------------------------------------
    // СБРАСЫВАЕМ СТАТУС
    // ------------------------------------------

    if (status) {

        status.textContent =
            "Внимательно осмотри предмет.";

    }


    // ------------------------------------------
    // ПЛАВНАЯ СМЕНА КАРТИНКИ
    // ------------------------------------------

    image.style.opacity = "0";

    // Клик по картинке — открыть увеличенную версию
    image.onclick = () => {
        openBugSearchLightbox(
            image.src,
            "Изображение для поиска бага"
        );
    };

    setTimeout(() => {

        image.onload = () => {
            image.style.opacity = "1";
        };

        image.src = card.image;

    }, 150);

}

function answerBugSearch(isBug) {

    if (
        bugSearchState.finished
    ) {

        return;
    }


    const card =
        bugSearchState.cards[
            bugSearchState.currentIndex
        ];


    if (!card) {

        return;
    }


    const bugButton =
        document.getElementById(
            "bugButton"
        );


    const normalButton =
        document.getElementById(
            "normalButton"
        );


    bugButton.disabled =
        true;

    normalButton.disabled =
        true;


    socket.emit(
        "bugsearch:card_selected",
        {
            cardId: card.id,

            answer:
                isBug
                    ? "bug"
                    : "no_bug"
                    }
    );

}

// ==================================================
// SEND CLICK TO SERVER
// ==================================================
function selectBugCard(cardId) {

    if (bugSearchState.finished) {
        return;
    }

    const buttons =
        document.querySelectorAll(".bug-card");

    buttons.forEach(button => {
        button.disabled = true;
    });

    socket.emit(
        "bugsearch:card_selected",
        {
            cardId
        }
    );
}

function renderBugSearchStatus() {

    const status =
        document.getElementById(
            "bugSearchStatus"
        );

    if (!status) {
        return;
    }

    status.textContent =
        `Найдено багов: ${bugSearchState.found}/3 | ` +
        `Ошибки: ${bugSearchState.mistakes}/2`;
}

// ==================================================
// CURRENT VOICE
// ==================================================


function stopVoice() {
    treeAnnouncementQueue.length = 0;
    treeAnnouncementAudio?.pause();
    treeAnnouncementAudio = null;

    if (!currentVoice) {
        return;
    }

    currentVoice.pause();
    currentVoice.currentTime = 0;
    currentVoice = null;
}

const reducedEffects = matchMedia("(prefers-reduced-motion: reduce)");
let sortingRun = 0;

function stopSortingChord() {
    if (sortingChord) sortingChord.disconnect();
    sortingChord = null;
}

function playSortingChord() {
    if (!musicEnabled || musicContext?.state !== "running") return;
    const ctx = musicContext;
    const output = ctx.createGain();
    output.gain.value = bugwartsFx.levels.music * 4;
    sortingChord = output;
    output.connect(ctx.destination);
    // A soft ascending D-major fanfare with a bell overtone.
    const notes = [293.66, 440, 587.33, 739.99, 880, 1174.66];
    notes.forEach((hz, i) => {
        const start = ctx.currentTime + [0, .1, .2, .31, .42, .42][i];
        for (const [ratio, volume, decay] of [[1, .036, 1.35], [2.01, .008, .58]]) {
            const tone = ctx.createOscillator();
            const amp = ctx.createGain();
            tone.frequency.value = hz * ratio;
            amp.gain.setValueAtTime(0, start);
            amp.gain.linearRampToValueAtTime(volume, start + .025);
            amp.gain.exponentialRampToValueAtTime(.0001, start + decay);
            tone.connect(amp).connect(output);
            tone.start(start);
            tone.stop(start + decay);
        }
    });
}

function stopSortingEffect() {
    sortingRun++;
    stopSortingChord();
    waitingScreen.classList.remove("sorting", "awaiting-crest");
    waitingScreen.querySelector(".sorting-dust")?.remove();
}

async function announceHouse() {
    if (!waitingScreen.dataset.house) return;
    const run = sortingRun;
    const crest = document.getElementById("assignedHouseCrest");
    waitingScreen.classList.add("awaiting-crest");
    // Don't hold up the Hat if a large PNG is slow to arrive.
    await Promise.race([crest.decode().catch(() => {}), new Promise(resolve => setTimeout(resolve, 1200))]);
    if (run !== sortingRun || waitingScreen.classList.contains("hidden")) return;
    waitingScreen.classList.remove("awaiting-crest");
    playHouseMotto();
    playSortingChord();
    waitingScreen.classList.add("sorting");
    if (!reducedEffects.matches) {
        const dust = document.createElement("div");
        dust.className = "sorting-dust";
        dust.setAttribute("aria-hidden", "true");
        crest.parentElement.append(dust);
        const radius = Math.max(90, crest.clientWidth / 2);
        for (let i = 0; i < 68; i++) {
            const spark = document.createElement("i");
            dust.append(spark);
            const angle = i * 2.4;
            const distance = radius * (.85 + Math.random() * .75);
            const at = (r, a, scale) => `translate(${r * Math.cos(a)}px, ${r * Math.sin(a)}px) scale(${scale})`;
            spark.animate([
                { transform: at(distance, angle, .2), opacity: 0 },
                { transform: at(distance * .8, angle + .3, 1), opacity: 1, offset: .19 },
                { transform: at(distance * .25, angle + .7, .45), opacity: .9, offset: .48 },
                { transform: at(distance * .75, angle + 1, 1.2), opacity: 1, offset: .68 },
                { transform: at(distance, angle + 1.2, 0), opacity: 0 }
            ], { duration: 1150 + Math.random() * 550, delay: Math.random() * 250, fill: "both" });
        }
    }
    setTimeout(() => { if (run === sortingRun) stopSortingEffect(); }, 2100);
}

function playHouseMotto() {
    const house = waitingScreen.dataset.house;
    if (house) playVoice(`/assets/sounds/bugwarts-voice/house-${house}-assignment.mp3`);
}

function applyVoiceSetting() {
    if (!voiceEnabled) {
        welcomeVoice?.pause();
        if (welcomeVoice) welcomeVoice.currentTime = 0;
        stopVoice();
    }
    if (isGamePaused) return;
    if (!document.getElementById("visualNovel").classList.contains("hidden")) {
        playNovelBeatVoice(currentScene);
    } else if (voiceEnabled && !waitingScreen.classList.contains("hidden")) {
        playHouseMotto();
    } else if (voiceEnabled && !joinScreen.classList.contains("hidden") && welcomeVoice) {
        welcomeVoice.play().catch(error => console.warn("Не удалось запустить озвучку:", error));
    }
}

// ==================================================
// SCENE TIMER
// ==================================================

let sceneTimerInterval = null;
let sceneTimerEndsAt = null;
let sceneTimerRemainingMs = null;
let serverTimeOffset = 0;

function startSceneTimer(endsAt, serverNow = null) {

    if (!sceneTimer) {
        return;
    }

    if (sceneTimerInterval) {
        clearInterval(sceneTimerInterval);
        sceneTimerInterval = null;
    }

    // Синхронизация часов клиента с сервером
    if (typeof serverNow === "number") {
        serverTimeOffset = serverNow - Date.now();
    }

    sceneTimerEndsAt = endsAt;
    sceneTimerRemainingMs = null;

    function updateSceneTimer() {

        const now = Date.now() + serverTimeOffset;

        const remaining =
            Math.max(
                0,
                sceneTimerEndsAt - now
            );

        renderSceneTimerRemaining(remaining);
        if (currentScene?.type === "tree_recovery") syncTreeRecovery(remaining);
        if (!isGamePaused) bugwartsFx.tick(remaining, musicContext);
        syncNovelTimeline();

        if (remaining <= 0) {

            clearInterval(sceneTimerInterval);
            sceneTimerInterval = null;

            sceneTimer.textContent = "⏱ 0:00";
        }
    }

    updateSceneTimer();

    sceneTimerInterval =
        setInterval(
            updateSceneTimer,
            250
        );
}

function pauseSceneTimer() {

    // Если таймер уже не запущен —
    // ничего не делаем.
    if (!sceneTimerEndsAt) {
        return;
    }

    // Запоминаем оставшееся время.
    sceneTimerRemainingMs =
        Math.max(
            0,
            sceneTimerEndsAt - (Date.now() + serverTimeOffset)
        );

    // Останавливаем интервал.
    if (sceneTimerInterval) {

        clearInterval(sceneTimerInterval);

        sceneTimerInterval = null;
    }

    // Таймер больше не должен продолжать
    // отсчитываться от старого endsAt.
    sceneTimerEndsAt = null;

    // Показываем зафиксированное время.
    renderSceneTimerRemaining(
        sceneTimerRemainingMs
    );
}

function renderSceneTimerRemaining(milliseconds) {

    if (!sceneTimer) {
        return;
    }

    const seconds =
        Math.max(
            0,
            Math.ceil(milliseconds / 1000)
        );

    const minutes =
        Math.floor(seconds / 60);

    const secs =
        seconds % 60;

    sceneTimer.textContent =
        `⏱ ${minutes}:${String(secs).padStart(2, "0")}`;
}

function stopSceneTimer() {
    bugwartsFx.countdown(false);

    if (sceneTimerInterval) {

        clearInterval(sceneTimerInterval);

        sceneTimerInterval = null;
    }

    sceneTimerEndsAt = null;
    sceneTimerRemainingMs = null;

    if (sceneTimer) {
        sceneTimer.textContent = "⏱ 0:00";
    }
}

// ==================================================
// SOCKET CONNECTION
// ==================================================

socket.on(
    "connect",
    () => {
        if (observing) return;
        const session = readPlayerSession();
        if (joinedThisTab && session && session.owner !== tabId) {
            showTransferredSession();
            return;
        }
        if (session?.nickname) {
            playerId = session.id;
            savedNickname = session.nickname;
        }

        console.log(
            "Socket подключён:",
            socket.id
        );

        if (
            gameId &&
            playerId &&
            savedNickname
        ) {

            console.log(
                "Пробуем восстановить игрока:",
                {
                    gameId,
                    playerId,
                    nickname: savedNickname
                }
            );

            isRestoringGame = true;

            socket.emit(
                "player:join_game",
                {
                    gameId,
                    nickname: savedNickname,
                    playerId,
                    restoreOnly: true
                }
            );

        }

    }
);


// ==================================================
// JOIN GAME
// ==================================================

joinButton.addEventListener(
    "click",
    joinGame
);


nicknameInput.addEventListener(
    "keydown",
    (event) => {

        if (event.key === "Enter") {

            joinGame();

        }

    }
);

function joinGame() {
    if (observing) return;

    console.log(
        "Попытка входа в игру"
    );

    const nickname =
        nicknameInput.value.trim();

    errorElement.textContent = "";

    if (!gameId) {

        errorElement.textContent =
            "В ссылке отсутствует код игры.";

        return;
    }

    if (!nickname) {

        errorElement.textContent =
            "Введите никнейм.";

        return;
    }

    joinButton.disabled = true;

    joinButton.textContent =
        "Подключение...";

    // Enter submits without the document click that normally unlocks audio.
    if (window.AudioContext && !musicContext) enableMusicOnGesture();

    // Reserve the shared ID before sending, even if two registration forms are open.
    function submit() {
        const session = readPlayerSession();
        playerId = session?.id || playerId;
        if (!session) savePlayerSession(null);
        isRestoringGame = Boolean(session?.nickname);
        socket.emit("player:join_game", {
            gameId, nickname: session?.nickname || nickname, playerId, restoreOnly: isRestoringGame
        });
    }
    if (navigator.locks) navigator.locks.request(playerKey, submit);
    else submit();
}



// ==================================================
// JOIN SUCCESS
// ==================================================

socket.on(
    "player:joined",
    ({
        nickname,
        restored = false,
        team = null,
        house = null,
        gameType = "harry-potter",
        gameStarted = false,
        scene = null,
        timer = null,
        bugSearch = null
    }) => {

        console.log(
            "Игрок вошёл:",
            {
                nickname,
                restored,
                team,
                house,
                gameStarted,
                scene,
                timer,
                bugSearch
            }
        );

        // ==========================================
        // СОХРАНЯЕМ НИКНЕЙМ
        // ==========================================

        if (nickname) {

            rememberPlayer(nickname);

            if (playerNickname) {
                playerNickname.textContent = nickname;
            }

        } else if (savedNickname && playerNickname) {

            playerNickname.textContent =
                savedNickname;

        }


        // ==========================================
        // ИГРОК УСПЕШНО ВОШЁЛ
        // ==========================================

        isRestoringGame = false;

        // Очень важно:
        // после успешного ответа сервера
        // экран ввода логина больше не показываем.

        if (joinScreen) {
            joinScreen.classList.add("hidden");
        }


        // ==========================================
        // ВОССТАНОВЛЕНИЕ
        // ==========================================

        if (restored) {

            console.log(
                "ИГРОК ВОССТАНОВЛЕН"
            );


            showAssignedGroup(house, team, gameType);

            // ------------------------------------------
            // Игра уже началась
            // ------------------------------------------

            if (gameStarted) {

                console.log(
                    "Игра уже идёт — ждём восстановленную сцену."
                );

                lobbyScreen.classList.add("hidden");
                teamScreen.classList.add("hidden");
                waitingScreen.classList.add("hidden");

                // game:started должен прийти от сервера
                // и уже показать gameScreen.

                return;
            }


            // ------------------------------------------
            // Игра ещё не началась
            // ------------------------------------------

            lobbyScreen.classList.add("hidden");
            teamScreen.classList.add("hidden");
            gameScreen.classList.add("hidden");

            waitingScreen.classList.remove("hidden");
            setBackgroundMusic(gameType === "classic" ? null : "welcome");
            playHouseMotto();
            return;
        }


        // ==========================================
        // НОВЫЙ ИГРОК
        // ==========================================

        if (welcomeVoice) {

            welcomeVoice.pause();
            welcomeVoice.currentTime = 0;

        }


        lobbyScreen.classList.add("hidden");
        teamScreen.classList.add("hidden");
        gameScreen.classList.add("hidden");
        showAssignedGroup(house, team, gameType);
        waitingScreen.classList.remove("hidden");
        setBackgroundMusic(gameType === "classic" ? null : "welcome");
        announceHouse();

    }
);

// ==================================================
// PLAYER: HOUSE CHANGED
// ==================================================

socket.on("player:house_changed", ({ house }) => {
    if (waitingScreen.classList.contains("hidden")) return;
    showAssignedGroup(house, null, "harry-potter");
    announceHouse();
});

// ==================================================
// PLAYER: RESTORE STATE
// ==================================================
socket.on(
    "player:restore_state",
    ({
        gameId,
        nickname,
        team,
        house,
        gameType = "harry-potter",
        snitchAnswer,
        garlandAnswer,
        potionAnswer,
        negativePotionAnswer,
        answerReveal,
        cloakAnswer,
        treeRole,
        score,
        status,
        scene,
        sceneState,
        pauseState,
        choiceId,
        timer,
        voting
    }) => {

        console.log(
            "🟢 Восстановлено состояние игрока:",
            {
                gameId,
                nickname,
                team,
                score,
                status,
                sceneId: scene?.id,
                sceneState,
                choiceId,
                timer,
                voting
            }
        );

        /* -------------------------------------------------
         * 1️⃣ Сохраняем ник для текущей партии
         * ------------------------------------------------- */
        if (nickname) {
            rememberPlayer(nickname);
            isRestoringGame = false;
            if (playerNickname) playerNickname.textContent = nickname;
        }

        /* -------------------------------------------------
         * 2️⃣ Отключаем все стартовые экраны, оставляем только игровую
         * ------------------------------------------------- */
        joinScreen?.classList.add("hidden");
        lobbyScreen?.classList.add("hidden");
        teamScreen?.classList.add("hidden");
        waitingScreen?.classList.add("hidden");
        kickedScreen?.classList.add("hidden");
        gameScreen?.classList.remove("hidden");

        if (observing) {
            observerInLobby = status === "lobby";
            observerLobby.classList.toggle("hidden", !observerInLobby);
            if (!observerInLobby) {
                welcomeVoice.pause();
                observerAudio.textContent = "Включить озвучку";
                observerAudio.classList.toggle("hidden", Boolean(musicContext) || status === "finished");
            }
            stopVoice();
            stopSnitchFlight();
            stopSceneTimer();
            if (isGamePaused && status !== "paused") hideGamePause();
            for (const id of ["visualNovel", "treeSpell", "garlandFire", "potionRecipe", "potionNegativeTest", "cloakSearch"]) {
                document.getElementById(id).classList.add("hidden");
            }
            if (observerInLobby) {
                gameScreen.classList.add("hidden");
                const statusLine = document.getElementById("observerStatus");
                const intro = joinScreen.querySelector(".bugwarts-entry-scene");
                if (intro) statusLine.before(intro);
                statusLine.textContent = "Ждём начала Турнира Четырёх Факультетов";
                if (welcomeVoice.paused) showObserverWelcomeButton();
                return;
            }
        } else {
            showAssignedGroup(house, team, gameType);
        }
        if (status === "lobby") {
            gameScreen?.classList.add("hidden");
            waitingScreen?.classList.remove("hidden");
            setBackgroundMusic(gameType === "classic" ? null : "welcome");
            return;
        }

        // -------------------------------------------------
        // 4️⃣ Восстанавливаем таймер сцены
        // -------------------------------------------------

        bugwartsFx.clear();
        bugwartsFx.countdown(!answerReveal && Object.hasOwn(MUSIC_BY_SCENE, scene?.id)
            && treeRole?.solvedHouses?.length !== 4);
        if (
            status === "playing" &&
            timer &&
            timer.endsAt
        ) {

            startSceneTimer(
                timer.endsAt,
                timer.serverNow
            );

        } else if (
            status === "paused" &&
            timer
        ) {

            // Во время паузы сервер должен прислать
            // оставшееся время.
            //
            // Поддерживаем два варианта:
            // timer.remainingMs
            // timer.remainingSeconds

            if (
                typeof timer.remainingMs === "number"
            ) {

                sceneTimerRemainingMs =
                    Math.max(
                        0,
                        timer.remainingMs
                    );

                renderSceneTimerRemaining(
                    sceneTimerRemainingMs
                );

            } else if (
                typeof timer.remainingSeconds === "number"
            ) {

                sceneTimerRemainingMs =
                    Math.max(
                        0,
                        timer.remainingSeconds * 1000
                    );

                renderSceneTimerRemaining(
                    sceneTimerRemainingMs
                );

            } else if (
                timer.endsAt
            ) {

                // Запасной вариант:
                // если сервер всё ещё прислал endsAt.
                startSceneTimer(
                    timer.endsAt
                );

                pauseSceneTimer();

            } else {

                console.warn(
                    "⚠️ Игра на паузе, но сервер не прислал оставшееся время таймера:",
                    timer
                );

                stopSceneTimer();

            }

        } else {

            stopSceneTimer();

        }

        /* -------------------------------------------------
         * 5️⃣ Если сцена не пришла (обычно речь о лобби) – выходим
         * ------------------------------------------------- */
        if (!scene) {
            console.warn("⚪️ Сцена не пришла – игрок, вероятно, в лобби.");
            return;
        }
        // -------------------------------------------------
        // Игра была на паузе во время переподключения
        // ------------------------------------- ------------

        if (status === "paused") {

            console.log(
                "⏸️ Игрок восстановлен во время паузы"
            );

            showGamePause();

        }

        /* -------------------------------------------------
         * 6️⃣ Сохраняем сцену в глобальную переменную
         * ------------------------------------------------- */
        currentScene = scene;
        garlandSelectedAnswer = garlandAnswer ?? null;
        updateScenePresentation(scene);
        if (answerReveal) queueMicrotask(() => showAnswerReveal(answerReveal));
        if (scene.novelVoting) {
            renderNovelVoting(scene, snitchAnswer);
            return;
        }
        if (scene.type === "visual_novel") {
            renderVisualNovel(scene, false, status === "finished");
            return;
        }
        if (scene.type === "tree_spell" || scene.type === "tree_recovery") {
            treeCurrentRole = treeRole;
            renderTreeSpell(treeRole);
            return;
        }
        if (scene.type === "potion_negative_test") {
            negativePotionOrder = [];
            renderNegativePotionTest(scene, timer, negativePotionAnswer);
            return;
        }
        if (scene.type === "potion_recipe") {
            renderPotionRecipe(scene, timer, potionAnswer);
            return;
        }
        if (scene.type === "cloak_search") {
            cloakSelectedZone = cloakAnswer ?? null;
            renderCloakSearch(scene);
            return;
        }
        if (scene.type === "garland_fire") {
            renderGarlandFire(scene);
            return;
        }
        if (scene.type === "snitch_flight") {
            renderSnitchFlight(scene, timer);
            return;
        }
        if (scene.type === "snitch_mystery" || scene.type === "snitch_announcement") {
            snitchDialogueIndex = 0;
            renderSnitchMystery(scene, snitchAnswer);
            return;
        }

       /* -------------------------------------------------
         * 7️⃣  Специальный рендер для каждой категории сцен
         * ------------------------------------------------- */

        // -------------------------------------------------
        // 7.1 Обычная (не bug_search) сцена
        // -------------------------------------------------
        if (scene.type !== "bug_search") {

            // ---------- ФОН ----------
            if (gameBackground && scene.background) {
                gameBackground.style.backgroundImage = `url("${scene.background}")`;
            }

            // ---------- ПЕРСОНАЖИ ----------
            if (charactersLayer) {
                charactersLayer.innerHTML = "";
                const chars = scene.characters ||
                    (scene.character ? [scene.character] : []);
                chars.forEach(ch => {
                    const frame = document.createElement("div");
                    frame.className = "character-frame";

                    const img = document.createElement("img");
                    img.className = "character-avatar";
                    img.src = ch.image;
                    img.alt = ch.name || "";

                    const name = document.createElement("div");
                    name.className = "character-frame-name";
                    name.textContent = ch.name || "";

                    frame.appendChild(img);
                    frame.appendChild(name);
                    charactersLayer.appendChild(frame);
                });
            }

            // ---------- ТЕКСТ ----------
            if (dialogueText) {
                dialogueText.textContent = scene.text || "";
            }

            // ---------- ОЗВУЧКА ----------
            if (scene.voice) {
                playVoice(scene.voice);
            }

            // ---------- КНОПКИ ВЫБОРА ----------
            if (choiceButtons) {
                choiceButtons.innerHTML = "";
                (scene.choices || []).forEach(choice => {
                    const btn = document.createElement("button");
                    btn.className = "game-choice-button";
                    btn.textContent = choice.text;
                    btn.dataset.choiceId = choice.id;

                    // Если уже был сделан выбор – отмечаем и блокируем
                    if (choiceId && choiceId === choice.id) {
                        btn.classList.add("selected");
                        btn.disabled = true;
                    }

                    btn.addEventListener("click", () => {
                        console.log("🟢 Выбран вариант:", choice.id);
                        markSelectedButton(btn, ".choice-buttons");
                        // блокируем все кнопки, чтобы избежать двойных кликов
                        choiceButtons.querySelectorAll("button")
                            .forEach(b => b.disabled = true);
                        socket.emit("player:choice", { choiceId: choice.id });
                    });

                    choiceButtons.appendChild(btn);
                });
            }

            // ---------- ВОССТАНОВЛЕНИЕ ГОЛОСОВАНИЯ ----------
            if (voting && voting.active) {
                console.log("🔔 Восстанавливаем активное голосование", voting);
                if (choiceId) {
                    choiceButtons.querySelectorAll("button")
                        .forEach(b => {
                            if (b.dataset.choiceId !== choiceId) b.disabled = true;
                        });
                }
            }

            // ---------- ДЕЛАЕМ ПАНЕЛЬ ДИАЛОГА ВИДИМОЙ ----------
            if (dialoguePanel) {
                dialoguePanel.classList.remove("hidden");
            }
        }

        // -------------------------------------------------
        // 7.2  BUG‑SEARCH СЦЕНА
        // -------------------------------------------------
        else {

            // Фон (тот же, что и у обычных сцен)
            if (gameBackground && scene.background) {
                gameBackground.style.backgroundImage = `url("${scene.background}")`;
            }

            // Очищаем персонажей, потому что в bug‑search их не показываем
            if (charactersLayer) {
                charactersLayer.innerHTML = "";
            }

            // Скрываем обычный диалог, потому что он не используется в bug‑search
            if (dialoguePanel) {
                dialoguePanel.classList.add("hidden");
            }

            // ----------------- ВОССТАНАВЛИВАЕМ СОСТОЯНИЕ -----------------
            // sceneState пришёл от сервера (mistakes, foundBugs, answeredCards, status)
            const restoredState = {
                mistakes: sceneState?.mistakes ?? 0,
                found:    sceneState?.foundBugs?.length ?? 0,
                finished: sceneState?.status === "won" || sceneState?.status === "lost",

                // массив карточек берём из самой сцены – он всегда одинаковый
                cards: scene.cards || [],

                // Текущий индекс = количество уже отвеченных карточек
                currentIndex: (sceneState?.answeredCards?.length) ?? 0,

                // Сохраняем всю сцену, чтобы renderBugSearchScene могла её использовать
                scene
            };

            // Используем уже готовую функцию рендера bug‑search,
            // передаём в неё сцену и восстановленное состояние
            renderBugSearchScene(scene, restoredState);
        }
    }
);


function restoreGameControlsAfterResume() {

    if (isGamePaused) {
        return;
    }

    // ------------------------------------------
    // ОБЫЧНАЯ СЦЕНА
    // ------------------------------------------

    if (
        currentScene &&
        currentScene.type !== "bug_search"
    ) {

        if (choiceButtons) {

            const buttons =
                choiceButtons.querySelectorAll("button");

            buttons.forEach(button => {

                // Если игрок уже сделал выбор,
                // оставляем все кнопки заблокированными.
                if (
                    choiceButtons.querySelector(
                        "button.selected"
                    )
                ) {

                    button.disabled = true;

                } else {

                    // Если выбора ещё не было —
                    // после паузы снова разрешаем выбор.
                    button.disabled = false;

                }

            });

        }

        return;
    }

    // ------------------------------------------
    // BUG SEARCH
    // ------------------------------------------

    if (
        currentScene &&
        currentScene.type === "bug_search"
    ) {

        if (
            bugSearchState &&
            !bugSearchState.finished
        ) {

            const bugButton =
                document.getElementById(
                    "bugButton"
                );

            const normalButton =
                document.getElementById(
                    "normalButton"
                );

            if (bugButton) {
                bugButton.disabled = false;
            }

            if (normalButton) {
                normalButton.disabled = false;
            }

        }

    }
}

// ==================================================
// JOIN ERROR
// ==================================================

socket.on(
    "player:join_error",
    ({ message }) => {
        if (isRestoringGame) {
            const wasPlaying = joinedThisTab;
            forgetPlayer();
            // A player removed while offline may still have the lobby or scene open.
            if (wasPlaying) {
                location.reload();
                return;
            }
        }

        console.error(
            "Ошибка входа:",
            message
        );


        errorElement.textContent =
            message;


        joinButton.disabled =
            false;


        joinButton.textContent =
            "Присоединиться";

    }
);


// ==================================================
// LOBBY UPDATE
// ==================================================

// ==================================================
// BUG SEARCH RESULT
// ==================================================
socket.on(
    "bugsearch:result",
    ({
        cardId,
        answer,
        correct,
        found,
        mistakes,
        finished,
        result,
        points
    }) => {

        console.log(
            "Результат bug search:",
            {
                cardId,
                correct,
                found,
                mistakes,
                finished,
                result,
                points
            }
        );


        bugSearchState.found =
            found;


        bugSearchState.mistakes =
            mistakes;


        const status =
            document.getElementById(
                "bugSearchStatus"
            );


        // ------------------------------------------
        // ПРАВИЛЬНО
        // ------------------------------------------

        if (correct) {

            if (status) {
        
                if (answer === "bug") {
        
                    status.textContent =
                        "✅ Верно! Баг найден.";
        
                } else {
        
                    status.textContent =
                        "✅ Верно! Здесь всё нормально.";
        
                }
        
            }
        
        }


        // ------------------------------------------
        // НЕПРАВИЛЬНО
        // ------------------------------------------

        else {

            if (status) {

                status.textContent =
                    answer === "bug"
                        ? "❌ Здесь бага нет."
                        : "❌ Здесь был баг!";
                }

        }


        // ------------------------------------------
        // ИГРА ЗАКОНЧЕНА ПОБЕДОЙ
        // ------------------------------------------

        if (
            finished &&
            result === "win"
        ) {

            bugSearchState.finished =
                true;


            if (status) {

                status.textContent =
                    `🎉 Все баги найдены! +${points} очков.`;

            }


            setTimeout(
                () => {

                    finishBugSearch();

                },
                1500
            );


            return;
        }


        // ------------------------------------------
        // ПРОИГРЫШ
        // ------------------------------------------

        if (
            finished &&
            result === "lose"
        ) {

            bugSearchState.finished =
                true;


            if (status) {

                status.textContent =
                    "💥 Слишком много ошибок. Ты проиграл в этой мини-игре.";

            }


            setTimeout(
                () => {

                    finishBugSearch();

                },
                1500
            );


            return;
        }


        // ------------------------------------------
        // ПЕРЕХОД К СЛЕДУЮЩЕЙ КАРТИНКЕ
        // ------------------------------------------

        setTimeout(
            () => {

                bugSearchState.currentIndex++;

                showBugSearchCard();

            },
            1200
        );

    }
);

// ==================================================
// BUG SEARCH WIN
// ==================================================
function showBugSearchWin(points) {

    const status =
        document.getElementById(
            "bugSearchStatus"
        );

    if (status) {

        status.textContent =
            `🎉 Все баги найдены! +${points} очков. ` +
            `Ждём окончания таймера...`;

    }

    document
        .querySelectorAll(".bug-card")
        .forEach(button => {

            button.disabled = true;

        });
}

// ==================================================
// BUG SEARCH LOSE
// ==================================================
function showBugSearchLose() {

    const status =
        document.getElementById(
            "bugSearchStatus"
        );

    if (status) {

        status.textContent =
            "💥 Слишком много ошибок. " +
            "Ты проиграл эту сцену.";

    }

    document
        .querySelectorAll(".bug-card")
        .forEach(button => {

            button.disabled = true;

        });
}

function finishBugSearch() {

    console.log(
        "Bug search завершён"
    );


    bugSearchState.finished =
        true;


    const bugSearch =
        document.getElementById(
            "bugSearch"
        );


    const status =
        document.getElementById(
            "bugSearchStatus"
        );


    const bugButton =
        document.getElementById(
            "bugButton"
        );


    const normalButton =
        document.getElementById(
            "normalButton"
        );


    bugButton.disabled =
        true;


    normalButton.disabled =
        true;


    if (status) {

        status.textContent =
            "Мини-игра завершена.";

    }


    /*
     * Здесь НЕ нужно вручную переходить
     * на следующую сцену.
     *
     * Сервер сам перейдёт туда после
     * истечения duration.
     */
}

// All players share the server's 90-second clock. Only testimony navigation is local.
let savedSnitchAnswer = null;
let flightAnimationFrame = null;
let flightTimerEndsAt = 0;
let flightClockOffset = 0;
const snitchClickPositions = [];
function stopSnitchFlight() {
    if (flightAnimationFrame !== null) cancelAnimationFrame(flightAnimationFrame);
    flightAnimationFrame = null;
    snitchClickPositions.length = 0;
    document.querySelectorAll(".snitch-score-popup, .snitch-trail").forEach(node => node.remove());
    document.getElementById("snitchFlight")?.classList.add("hidden");
}
let vnBeatIndex = 0;
let lastRenderedNovelBeat = null;
let novelTextFrame = null;
let vnSceneId = null;
const VN_ASSETS = {
    characters: {
        "Альберт Деплоймор": "Albert_Deploymore_tech_new_year_just_talking-v2.png",
        "Минерва Баггонагалл": "minerva-baggonagall-strict.png",
        "Северин Снейпшот": "Severin_Snapeshot_tech_new_year.png",
        "Гаррет Поттерн": "Garrett_Pattern_tech_new_year.png",
        "Рональд Рандомли": "Ronald_Randomly_tech_new_year.png",
        "Гермина Грейдтест": "hermina-gradetest-friendly.png",
        "Драко Малфич": "Draco_Malfeature_tech_new_year.png",
        "Шляпа Сортировочная 2.0": "Sorting_Hat_tech_new_year.png"
    },
    backgrounds: {
        1: "backgrounds/hall_tech_new_year.png",
        2: "backgrounds/hall_tech_new_year.png",
        3: "backgrounds/hall_tech_new_year.png",
        4: "backgrounds/Room_of_snitch_tech_new_year.png",
        5: "backgrounds/Room_of_snitch_tech_new_year.png",
        6: "backgrounds/Room_of_snitch_tech_new_year.png",
        7: "backgrounds/Snitch_catching_hall_tech_new_year.png",
        8: "backgrounds/hall_error_tech_new_year.png",
        9: "backgrounds/hall_error_tech_new_year.png",
        10: "backgrounds/hall_error_tech_new_year.png",
        11: "backgrounds/requirements_room_tech_new_year.png",
        12: "backgrounds/potion_laboratory_tech_new_year.png",
        13: "backgrounds/potion_laboratory_tech_new_year.png",
        14: "backgrounds/potion_laboratory_tech_new_year.png",
        15: "backgrounds/potion_laboratory_tech_new_year.png",
        16: "backgrounds/hall_error_tech_new_year.png",
        17: "backgrounds/hall_error_tech_new_year.png",
        18: "backgrounds/hall_tech_fixed_new_year.png"
    }
};
// Alternate portraits are chosen per dialogue beat; neutral art remains the fallback.
const VN_EXPRESSIONS = {
    "Альберт Деплоймор": {
        talking: "Albert_Deploymore_tech_new_year_just_talking-v2.png",
        event: "Albert_Deploymore_tech_new_year_just_talking-v2.png",
        guilty: "Albert_Deploymore_tech_new_year_guilty_smile-v2.png",
        panic: "Albert_Deploymore_tech_new_year_panic-v2.png"
    },
    "Минерва Баггонагалл": {
        indignation: "minerva-baggonagall-indignant.png",
        strict: "minerva-baggonagall-strict.png",
        approval: "minerva-baggonagall-warm-smile.png"
    },
    "Северин Снейпшот": {
        pride: "Severin_Snapeshot_tech_new_year_Hidden_pride.png",
        irritation: "Severin_Snapeshot_tech_new_year_irritation.png",
        sarcasm: "Severin_Snapeshot_tech_new_year_sarcasm.png"
    }
};
function novelPortrait(name, screenNumber, beatIndex, active) {
    const neutral = VN_ASSETS.characters[name];
    if (!active || !VN_EXPRESSIONS[name]) return neutral;
    const mood = VN_EXPRESSIONS[name];
    const key = screenNumber + ":" + beatIndex;
    if (name === "Альберт Деплоймор") {
        if (["3:6","3:14","3:16","4:3","4:6","7:9","7:10","7:12","9:7","9:10","11:7","11:9","14:2","14:4","16:5","16:7","16:18","16:20","16:22","16:24","16:26"].includes(key)) return mood.guilty;
        if (["3:10","3:11","3:12","3:17","4:5","6:0","7:7","7:13","9:4","9:11","14:0","16:0","16:3"].includes(key)) return mood.panic;
        if ([1,3,6,7,9,11,13,16,17,18].includes(screenNumber) && (beatIndex === 0 || [3,6,7,16,17,18].includes(screenNumber) && beatIndex < 3)) return mood.event;
        return mood.talking;
    }
    if (name === "Минерва Баггонагалл") {
        if (["3:7","3:13","3:15","4:1","4:6","6:7","7:11","7:13","9:6","9:9","16:19","16:25"].includes(key)) return mood.indignation;
        if (["3:1","4:0","4:2","4:8","4:9","5:12","5:13","6:10","8:2","11:0","14:5","16:1","16:6","16:33"].includes(key)) return mood.strict;
        if ([17,18].includes(screenNumber)) return mood.approval;
        return mood.strict;
    }
    if (name === "Северин Снейпшот") {
        if (["13:5","13:6","15:3","17:21","18:7"].includes(key)) return mood.pride;
        if (["9:8","9:12","12:1","12:3","12:7","13:7","14:1","14:3","16:23","16:28","17:21"].includes(key)) return mood.irritation;
        return mood.sarcasm;
    }
    return neutral;
}
const VN_CHAR_BASE = "/assets/characters/NewYearsCH/";
const VN_BG_BASE = "/assets/";

function playSceneSound(src) {
    if (!src) return;
    const sound = new Audio(src);
    bugwartsFx.track(sound, "effects");
    sound.play().catch(error => console.warn("Не удалось воспроизвести звук сцены:", error));
}
function novelElapsedMs(scene) {
    const remaining = isGamePaused ? sceneTimerRemainingMs
        : sceneTimerEndsAt === null ? null : sceneTimerEndsAt - Date.now() - serverTimeOffset;
    return remaining === null ? 0 : Math.max(0, scene.duration * 1000 - remaining);
}

// Derive the entire finale from the scene clock, including on pause and rejoin.
const finaleLayer = document.getElementById("finaleCountdown");
const finaleLabel = finaleLayer.querySelector("strong");
const finaleRain = finaleLayer.querySelector(".finale-rain");
let finaleFrame = null;

function prepareFinaleRain() {
    if (finaleRain.childElementCount || reducedEffects.matches) return;
    const glyphs = "0101アイウエオカキクケコ0123456789";
    for (let i = 0; i < 40; i++) {
        const column = document.createElement("span");
        column.textContent = Array.from({ length: 42 }, () =>
            glyphs[Math.floor(Math.random() * glyphs.length)]).join("");
        column.style.setProperty("--speed", 0.6 + Math.random());
        column.style.top = -Math.random() * 110 + "%";
        finaleRain.appendChild(column);
    }
}

function syncFinale(scene) {
    cancelAnimationFrame(finaleFrame);
    const config = scene.screen?.finale;
    if (!config || scene !== currentScene) {
        finaleLayer.classList.add("hidden");
        return;
    }
    if (!isGamePaused) finaleFrame = requestAnimationFrame(() => syncFinale(scene));
    const remaining = scene.duration * 1000 - novelElapsedMs(scene);
    const countdown = remaining - config.successMs;
    const visible = countdown <= config.seconds * 1000;
    finaleLayer.classList.toggle("hidden", !visible);
    if (!visible) return;

    const success = countdown <= 0;
    const number = Math.ceil(countdown / 1000);
    const label = success ? "BUILD SUCCESSFUL" : String(number);
    if (finaleLabel.textContent !== label) {
        finaleLabel.textContent = label;
        finaleLayer.classList.toggle("success", success);
        if (success) prepareFinaleRain();
    }
    const progress = success ? 1 - remaining / config.successMs : number - countdown / 1000;
    const opacity = Math.min(1, progress * 7, (1 - progress) * 5);
    finaleLabel.style.opacity = reducedEffects.matches ? 1 : opacity;
    finaleLabel.style.transform = reducedEffects.matches || success
        ? "none" : `scale(${0.54 + 0.8 * Math.sqrt(progress)})`;
    if (success) finaleRain.style.setProperty("--fall", progress * 100 + "vh");
}

function scheduledNovelBeat(scene) {
    const elapsed = novelElapsedMs(scene);
    return Math.max(0, scene.beatStartsMs.findLastIndex(start => start <= elapsed));
}

function syncNovelTimeline() {
    const scene = currentScene;
    if (isGamePaused || !scene?.beatStartsMs || vnSceneId !== scene.id ||
        document.getElementById("visualNovel").classList.contains("hidden")) return;
    const index = scheduledNovelBeat(scene);
    if (index === vnBeatIndex) return;
    vnBeatIndex = index;
    renderVisualNovel(scene, true);
}

function playNovelBeatVoice(scene) {
    if (scene.screen?.finale && !finaleLayer.classList.contains("hidden")) return;
    const beat = scene.screen.beats[vnBeatIndex];
    if (!beat || (scene.novelVoting && vnBeatIndex === scene.screen.beats.length - 1)) {
        stopVoice();
        return;
    }
    // Capture lateness before requesting audio. Loading metadata must not skip the opening.
    const offset = scene.beatStartsMs
        ? (novelElapsedMs(scene) - scene.beatStartsMs[vnBeatIndex]) / 1000 : 0;
    const audio = playVoice(beat.voice);
    // Normal timer ticks and network jitter should still play the entire recording.
    if (!audio || offset < 0.75) return;
    const syncAudio = () => {
        if (currentVoice !== audio || !Number.isFinite(audio.duration)) return;
        if (offset >= audio.duration) stopVoice();
        else audio.currentTime = offset;
    };
    if (audio.readyState >= 1) syncAudio();
    else audio.addEventListener("loadedmetadata", syncAudio, { once: true });
}

function advanceNovelBeat() {
    if (isGamePaused || !currentScene?.novelVoting || vnBeatIndex >= currentScene.screen.beats.length - 1) return;
    vnBeatIndex++;
    renderVisualNovel(currentScene, true);
}

function formatStoryScene(scene) {
    return scene ? "Сцена " + scene.number + " / " + scene.total : "";
}

function revealNovelText(text, animate) {
    const element = document.getElementById("vnText");
    if (novelTextFrame !== null) cancelAnimationFrame(novelTextFrame);
    novelTextFrame = null;
    element.scrollTop = 0;
    if (!animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        element.textContent = text;
        return;
    }

    const characters = Array.from(text);
    const duration = Math.min(1800, characters.length * 22);
    const started = performance.now();
    element.textContent = "";
    function draw(now) {
        const count = Math.min(characters.length, Math.floor((now - started) / duration * characters.length));
        element.textContent = characters.slice(0, count).join("");
        novelTextFrame = count < characters.length ? requestAnimationFrame(draw) : null;
    }
    novelTextFrame = requestAnimationFrame(draw);
}

function renderVisualNovel(scene, preserve = false, finished = false) {
    const screen = scene.screen;
    if (!preserve || vnSceneId !== scene.id) {
        vnBeatIndex = scene.novelVoting ? screen.beats.length - 1
            : scene.beatStartsMs ? scheduledNovelBeat(scene) : 0;
    }
    if (finished) vnBeatIndex = screen.beats.length - 1;
    vnSceneId = scene.id;
    const awards = document.getElementById("vnAwards");
    const showAwards = Boolean(scene.tournamentResults) && (vnBeatIndex > 0 || (preserve && !awards.classList.contains("hidden")));
    if (!preserve) awards.replaceChildren();
    awards.classList.toggle("hidden", !showAwards);
    if (showAwards && !awards.hasChildNodes()) {
        const { results, houseScores } = scene.tournamentResults;
        const winners = renderHouseResults(results, houseScores, awards, true);
        if (!finished && preserve && winners.length) bugwartsFx.fireworks(winners);
    }
    stopSnitchFlight();
    for (const id of ["snitchMystery","garlandFire","cloakSearch","potionRecipe","potionNegativeTest","treeSpell"])
        document.getElementById(id)?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    const visualNovel = document.getElementById("visualNovel");
    visualNovel.classList.remove("hidden");
    syncFinale(scene);
    visualNovel.querySelector(".vn-dialogue").classList.toggle("hidden", finished);
    visualNovel.querySelector(".vn-top").classList.toggle("hidden", finished);
    document.getElementById("vnSceneTitle").textContent = scene.novelVoting ? "" : scene.storyScene?.title || screen.title;
    const background = document.getElementById("vnBackground");
    const backgroundFile = screen.backgroundFile || VN_ASSETS.backgrounds[screen.number];
    background.style.backgroundImage = backgroundFile ? 'linear-gradient(#07112233, #07112277), url("' + VN_BG_BASE + (backgroundFile.startsWith("characters/") ? "characters/NewYearsCH/" + backgroundFile.slice(11) : "backgrounds/NewYearBG/" + backgroundFile.slice(12)) + '")' : "";
    const characters = document.getElementById("vnCharacters");
    characters.replaceChildren();
    const beat = screen.beats[vnBeatIndex];
    const active = beat?.speaker || "";
    visualNovel.classList.toggle("vn-story", !scene.novelVoting && !showAwards);
    visualNovel.dataset.speakerSide = ["Альберт Деплоймор", "Северин Снейпшот", "Рональд Рандомли", "Драко Малфич"].includes(active) ? "right" : "left";
    // The dialogue panel shows only the current speaker; narration has no portrait.
    const filename = beat?.portrait || novelPortrait(active, beat?.sourceScreen ?? screen.number, beat?.sourceIndex ?? vnBeatIndex, true);
    if (filename) {
        const character = document.createElement("div");
        character.className = "vn-character active";
        const img = document.createElement("img");
        img.src = VN_CHAR_BASE + filename;
        img.alt = active;
        img.loading = "eager";
        img.onerror = () => { character.remove(); };
        character.appendChild(img);
        characters.appendChild(character);
    }
    document.getElementById("vnSpeaker").textContent = beat?.speaker || "Рассказчик";
    if (!preserve || finished || beat !== lastRenderedNovelBeat) {
        revealNovelText(beat?.text || "История продолжается...", !scene.novelVoting && !finished);
    }
    if (!isGamePaused && !finished) {
        playNovelBeatVoice(scene);
        const beatElapsed = scene.beatStartsMs ? novelElapsedMs(scene) - scene.beatStartsMs[vnBeatIndex] : 0;
        if (beat !== lastRenderedNovelBeat && beatElapsed < 800) playSceneSound(beat?.sound);
    }
    lastRenderedNovelBeat = beat;
    document.getElementById("vnProgress").textContent = (vnBeatIndex + 1) + " / " + screen.beats.length;
    const nextLabel = scene.storyScene?.continues ? "Ожидаем продолжения…" : "Ожидаем следующую сцену…";
    document.getElementById("vnNext").textContent = finished ? "Игра завершена" : vnBeatIndex < screen.beats.length - 1 ? "Далее ▸" : nextLabel;
    const previous = document.getElementById("vnPrev");
    const next = document.getElementById("vnNext");
    previous.classList.toggle("hidden", !scene.novelVoting);
    next.classList.toggle("hidden", !scene.novelVoting);
    next.disabled = vnBeatIndex >= screen.beats.length - 1;
    previous.disabled = finished || vnBeatIndex === 0;
    document.getElementById("vnVote").classList.toggle("hidden", !scene.novelVoting);
}
document.getElementById("vnPrev")?.addEventListener("click", () => {
    if (!currentScene?.novelVoting || isGamePaused) return;
    if (vnBeatIndex > 0) { vnBeatIndex--; renderVisualNovel(currentScene,true); }
});
document.getElementById("vnNext")?.addEventListener("click", advanceNovelBeat);
const ANSWER_REVEAL_GROUPS = {
    "snitch-theft": "vnVoteOptions",
    "garland-fire": "garlandOptions",
    "potion-recipe": "potionIngredients",
    "potion-negative-test": "potionNegativeOptions"
};

function showAnswerReveal(reveal) {
    if (currentScene?.id !== reveal.sceneId) return;
    if (reveal.sceneId === "invisibility-cloak") {
        showCloakResult(reveal.correctIds[0]);
        return;
    }
    const group = document.getElementById(ANSWER_REVEAL_GROUPS[reveal.sceneId]);
    if (reveal.sceneId === "potion-recipe") {
        if (!group.childElementCount) renderPotionRecipe(currentScene, { endsAt: Date.now() });
        clearInterval(potionPhaseInterval);
        potionPhaseInterval = null;
    }
    const correctIds = new Set(reveal.correctIds.map(String));
    for (const button of group.querySelectorAll("button")) {
        const correct = correctIds.has(button.dataset.revealAnswer);
        const selected = button.classList.contains("selected");
        button.disabled = true;
        button.classList.remove("selected");
        button.classList.toggle("answer-reveal-target", correct);
        button.classList.toggle("answer-reveal-wrong", selected && !correct);
    }
}

socket.on("minigame:answer_reveal", ({ reveal, timer }) => {
    if (currentScene?.id !== reveal.sceneId) return;
    bugwartsFx.countdown(false);
    if (timer?.endsAt) startSceneTimer(timer.endsAt, timer.serverNow);
    showAnswerReveal(reveal);
});

function renderNovelVoting(scene, answer = null) {
    savedSnitchAnswer = answer;
    renderVisualNovel(scene);
    const options = document.getElementById("vnVoteOptions");
    options.replaceChildren();
    for (const suspect of scene.suspects) {
        const button = document.createElement("button");
        button.type = "button";
        const portrait = document.createElement("img");
        const portraitFile = VN_ASSETS.characters[suspect.name];
        portrait.src = portraitFile ? VN_CHAR_BASE + portraitFile : suspect.image;
        portrait.alt = "";
        portrait.addEventListener("error", () => portrait.remove(), { once: true });
        const name = document.createElement("span");
        name.textContent = suspect.name;
        button.append(portrait, name);
        button.dataset.suspect = suspect.id;
        button.dataset.revealAnswer = suspect.id;
        button.classList.toggle("selected",savedSnitchAnswer === suspect.id);
        button.setAttribute("aria-pressed",String(savedSnitchAnswer === suspect.id));
        button.addEventListener("click", () => {
            if (isGamePaused || currentScene?.id !== "snitch-theft") return;
            socket.emit("snitch:answer",{suspectId:suspect.id});
        });
        options.appendChild(button);
    }
    document.getElementById("vnVoteStatus").textContent = savedSnitchAnswer
        ? "Ответ сохранён. Можно изменить до окончания таймера."
        : "";
}
let treeCurrentRole = null;
const treeKeys = document.getElementById("treeKeys");
function renderTreeKeys(role) {
    if (!treeKeys.childElementCount) {
        for (const [house, file] of Object.entries(HOUSE_CRESTS)) {
            const key = document.createElement("div");
            key.dataset.house = house;
            const crest = new Image();
            crest.src = "/assets/backgrounds/NewYearBG/Faculty/" + file;
            crest.alt = HOUSE_NAMES[house];
            key.append(crest);
            treeKeys.append(key);
        }
    }
    if (observing) {
        document.getElementById("treeKeyCount").textContent =
            `Восстановлено ключей: ${role?.solvedHouses?.length ?? 0} из ${treeKeys.childElementCount}`;
    }
    for (const key of treeKeys.children) {
        const house = key.dataset.house;
        const lit = role?.solvedHouses?.includes(house) || (role?.house === house && role.solved);
        key.classList.toggle("lit", Boolean(lit));
        key.title = HOUSE_NAMES[house] + (lit ? " — ключ восстановлен" : " — ждём заклинание");
        key.firstElementChild.alt = key.title;
    }
}
function assignedTreeWords(role) {
    return role?.words ?? (role?.word ? [role.word] : []);
}

const treeRecovery = document.getElementById("treeRecovery");
function syncTreeRecovery(remainingMs) {
    // Use the shared scene clock, including after a pause or reconnect.
    const step = remainingMs > 5000 ? "error" : remainingMs > 2000 ? "backup" : "success";
    if (treeRecovery.dataset.step === step) return;
    treeRecovery.dataset.step = step;
    const houses = Object.keys(HOUSE_CRESTS);
    const solved = currentScene.solvedHouses;
    document.getElementById("treeRecoveryCount").textContent =
        `Восстановлено ключей: ${solved.length}/${houses.length}`;
    renderTreeKeys({ solvedHouses: step === "success" ? houses : solved });
}

function renderTreeSpell(role) {
    stopSnitchFlight();
    for (const id of ["snitchMystery", "garlandFire", "cloakSearch", "potionRecipe", "potionNegativeTest"])
        document.getElementById(id)?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    const section = document.getElementById("treeSpell");
    section.classList.remove("hidden");
    const recovering = currentScene.type === "tree_recovery";
    section.classList.toggle("recovering", recovering);
    delete treeRecovery.dataset.step;
    if (recovering) {
        document.getElementById("treeSpellInput").blur();
        syncTreeRecovery(currentScene.duration * 1000 - novelElapsedMs(currentScene));
        return;
    }
    if (observing) {
        treeCurrentRole = { solvedHouses: role?.solvedHouses ?? [] };
        document.getElementById("treeHouseAnnouncements").replaceChildren();
        renderTreeKeys(treeCurrentRole);
        return;
    }
    if (role) treeCurrentRole = role;
    const current = treeCurrentRole;
    renderTreeKeys(current);
    const assignments = assignedTreeWords(current);
    const card = document.getElementById("treeWordCard");
    card.replaceChildren();
    for (const { word, number } of assignments) {
        const row = document.createElement("div");
        const label = document.createElement("strong");
        label.textContent = word;
        const position = document.createElement("span");
        position.textContent = "Позиция в заклинании: " + number + " из " + current.wordCount;
        row.append(label, document.createElement("br"), position);
        card.appendChild(row);
    }
    if (!assignments.length) card.textContent = "Загрузка слова…";
    const form = document.getElementById("treeSpellForm");
    form.classList.toggle("hidden", !assignments.length || current.solved);
    document.getElementById("treeSpellFeedback").textContent = current?.solved ? "✨ Заклинание собрано! Факультет справился!" : "";
}
socket.on("tree:role", role => {
    treeCurrentRole = role;
    if (currentScene?.type === "tree_spell") renderTreeSpell(role);
});
socket.on("tree:submit_result", ({correct}) => {
    const feedback = document.getElementById("treeSpellFeedback");
    feedback.textContent = correct ? "✨ Верно! Заклинание сработало!" : "Порядок или слова неверны. Попробуй ещё!";
});
function playNextTreeAnnouncement() {
    if (treeAnnouncementAudio || !voiceEnabled || isGamePaused || currentScene?.type !== "tree_spell") return;
    const source = treeAnnouncementQueue.shift();
    if (!source) return;

    const audio = new Audio(source);
    bugwartsFx.track(audio, "voice");
    treeAnnouncementAudio = audio;
    const next = () => {
        if (treeAnnouncementAudio !== audio) return;
        treeAnnouncementAudio = null;
        playNextTreeAnnouncement();
    };
    audio.addEventListener("ended", next, { once: true });
    audio.addEventListener("error", next, { once: true });
    audio.play().catch(next);
}

socket.on("tree:house_solved", ({ house, announcement }) => {
    if (currentScene?.type !== "tree_spell") return;
    if (treeCurrentRole) {
        const solved = treeCurrentRole.solvedHouses ??= [];
        if (!solved.includes(house)) solved.push(house);
        if (solved.length === 4) bugwartsFx.countdown(false);
        renderTreeKeys(treeCurrentRole);
    }
    if (treeCurrentRole?.house === house) {
        treeCurrentRole.solved = true;
        renderTreeSpell();
    }
    if (!announcement) return;
    const line = document.createElement("li");
    line.textContent = announcement.text;
    document.getElementById("treeHouseAnnouncements").appendChild(line);
    if (voiceEnabled && announcement.voice) {
        treeAnnouncementQueue.push(announcement.voice);
        playNextTreeAnnouncement();
    }
});
document.getElementById("treeSpellForm")?.addEventListener("submit", event => {
    event.preventDefault();
    if (currentScene?.type !== "tree_spell" || !assignedTreeWords(treeCurrentRole).length || treeCurrentRole.solved || isGamePaused) return;
    socket.emit("tree:submit", {phrase:document.getElementById("treeSpellInput").value});
});

let negativePotionSelectedIds = [];
let negativePotionOrder = [];
function renderNegativePotionTest(scene, timer, restoredAnswer) {
    const endsAt = timer?.endsAt || Date.now() + scene.duration * 1000;
    if (Array.isArray(restoredAnswer)) negativePotionSelectedIds = restoredAnswer.slice();
    stopSnitchFlight();
    for (const id of ["snitchMystery", "garlandFire", "cloakSearch", "potionRecipe"]) {
        document.getElementById(id)?.classList.add("hidden");
    }
    if (potionPhaseInterval) { clearInterval(potionPhaseInterval); potionPhaseInterval = null; }
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    document.getElementById("potionNegativeTest").classList.remove("hidden");
    document.getElementById("potionNegativeTitle").textContent = scene.title;
    document.getElementById("potionNegativeQuestion").textContent = scene.question;
    const options = document.getElementById("potionNegativeOptions");
    const feedback = document.getElementById("potionNegativeFeedback");
    // Shuffle once, never after a click or timer update.
    if (!negativePotionOrder.length) {
        negativePotionOrder = scene.options.slice();
        for (let i = negativePotionOrder.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [negativePotionOrder[i], negativePotionOrder[j]] = [negativePotionOrder[j], negativePotionOrder[i]];
        }
    }
    function refresh() {
        options.replaceChildren();
        for (const option of negativePotionOrder) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "potion-negative-option";
            button.dataset.revealAnswer = option.id;
            button.textContent = (negativePotionSelectedIds.includes(option.id) ? "✓ " : "") + option.label;
            button.classList.toggle("selected", negativePotionSelectedIds.includes(option.id));
            button.setAttribute("aria-pressed", String(negativePotionSelectedIds.includes(option.id)));
            button.disabled = isGamePaused || Date.now() >= endsAt;
            button.addEventListener("click", () => {
                if (currentScene?.type !== "potion_negative_test" || isGamePaused || Date.now() >= endsAt) return;
                if (negativePotionSelectedIds.includes(option.id)) {
                    negativePotionSelectedIds = negativePotionSelectedIds.filter(id => id !== option.id);
                } else if (negativePotionSelectedIds.length < 2) {
                    negativePotionSelectedIds.push(option.id);
                }
                socket.emit("potion-negative:answer", { optionIds: negativePotionSelectedIds });
                refresh();
            });
            options.appendChild(button);
        }
        feedback.textContent = "Выбрано: " + negativePotionSelectedIds.length + " из 2. Ответ можно изменить до окончания времени.";
    }
    refresh();
}
socket.on("potion-negative:answer_result", ({ optionIds }) => {
    if (currentScene?.type === "potion_negative_test" && Array.isArray(optionIds)) {
        negativePotionSelectedIds = optionIds.slice();
    }
});

let potionSelectedIds = [];
let potionPhaseInterval = null;
function renderPotionRecipe(scene, timer, restoredAnswer) {
    if (potionPhaseInterval) clearInterval(potionPhaseInterval);
    potionPhaseInterval = null;
    if (Array.isArray(restoredAnswer)) potionSelectedIds = restoredAnswer.slice();
    stopSnitchFlight();
    for (const id of ["snitchMystery", "garlandFire", "cloakSearch"]) document.getElementById(id)?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    const section = document.getElementById("potionRecipe");
    section.classList.remove("hidden");
    document.getElementById("potionTitle").textContent = scene.title;
    const instructions = document.getElementById("potionInstructions");
    const ingredients = document.getElementById("potionIngredients");
    const parchment = document.getElementById("potionParchment");
    document.getElementById("potionRecipeText").textContent = scene.recipeText;
    const feedback = document.getElementById("potionFeedback");
    const end = timer?.endsAt || Date.now() + scene.duration * 1000;
    const selectionStart = end - (scene.duration - scene.memorizeSeconds) * 1000;
    // Shuffle once per scene rendering, not on each countdown tick or selection.
    const shuffledIngredients = scene.ingredients.slice();
    for (let i = shuffledIngredients.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffledIngredients[i], shuffledIngredients[j]] = [shuffledIngredients[j], shuffledIngredients[i]];
    }
    // The recipe is shown as prose on parchment, not as a list of ingredients.
    function refresh() {
        if (currentScene?.type !== "potion_recipe") {
            clearInterval(potionPhaseInterval);
            potionPhaseInterval = null;
            return;
        }
        const now = Date.now();
        const memorizing = now < selectionStart;
        const expired = now >= end;
        instructions.textContent = memorizing
            ? "Запомни каждый ингредиент! Рецепт исчезнет через " + Math.ceil((selectionStart - now) / 1000) + " сек."
            : "Выбери ровно 6 ингредиентов по памяти. Можно менять выбор до окончания времени.";
        parchment.classList.toggle("hidden", !memorizing);
        ingredients.classList.toggle("hidden", memorizing);
        ingredients.replaceChildren();
        for (const item of memorizing ? [] : shuffledIngredients) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "potion-ingredient";
            button.dataset.revealAnswer = item.id;
            button.textContent = (potionSelectedIds.includes(item.id) ? "✓ " : "") + item.label;
            button.classList.toggle("selected", potionSelectedIds.includes(item.id));
            button.disabled = memorizing || expired || isGamePaused;
            button.addEventListener("click", () => {
                if (Date.now() < selectionStart || Date.now() >= end || isGamePaused) return;
                if (potionSelectedIds.includes(item.id)) potionSelectedIds = potionSelectedIds.filter(id => id !== item.id);
                else if (potionSelectedIds.length < 6) potionSelectedIds.push(item.id);
                socket.emit("potion:answer", { ingredientIds: potionSelectedIds });
                refresh();
            });
            ingredients.appendChild(button);
        }
        feedback.textContent = memorizing ? "Прочитай пергамент и запомни состав зелья." :
            expired ? "Время вышло." : "Выбрано: " + potionSelectedIds.length + " из 6";
    }
    refresh();
    potionPhaseInterval = setInterval(refresh, 1000);
}
socket.on("potion:answer_result", ({ ingredientIds }) => {
    if (currentScene?.type === "potion_recipe" && Array.isArray(ingredientIds)) potionSelectedIds = ingredientIds.slice();
});

const CLOAK_ROOM_ASSETS = "/assets/backgrounds/NewYearBG/cloak-inspection/";
const CLOAK_ZONES = [
    { name: "Книжные полки", file: "bookshelves" },
    { name: "Сундуки", file: "trunks" },
    { name: "Зеркало", file: "mirror" },
    { name: "Письменный стол", file: "desk" }
];
let cloakSelectedZone = null;
let cloakInspectedZone = null;
const cloakZoom = document.getElementById("cloakZoom");
const cloakImage = document.getElementById("cloakRoomImage");
const cloakScale = 2.5;
let cloakDrag = null;
let cloakOffset = null;

function panCloak(x, y) {
    // Keep offsets relative to the frame when the phone rotates.
    const clamp = value => Math.max(1 - cloakScale, Math.min(0, value));
    cloakOffset = { x: clamp(x), y: clamp(y) };
    cloakImage.style.transform = `translate(${cloakOffset.x * 100}%, ${cloakOffset.y * 100}%) scale(${cloakScale})`;
}

function setCloakZoom(enabled, x = 0.5, y = 0.5) {
    cloakDrag = null;
    cloakZoom.classList.toggle("zoomed", enabled);
    cloakZoom.querySelector("span").textContent = enabled ? "− Отдалить" : "+ Приблизить";
    if (cloakZoom.disabled) cloakZoom.removeAttribute("aria-label");
    else cloakZoom.setAttribute("aria-label", cloakImage.alt + (enabled ? " — отдалить" : " — приблизить"));
    if (enabled) {
        panCloak(0.5 - x * cloakScale, 0.5 - y * cloakScale);
    } else {
        cloakOffset = null;
        cloakImage.style.transform = "";
    }
}

cloakZoom.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || isGamePaused) return;
    cloakDrag = null;
    if (!cloakOffset) return;
    cloakZoom.setPointerCapture(event.pointerId);
    cloakDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: cloakOffset };
});

cloakZoom.addEventListener("pointermove", event => {
    if (cloakDrag?.id !== event.pointerId || isGamePaused) return;
    const dx = event.clientX - cloakDrag.x;
    const dy = event.clientY - cloakDrag.y;
    if (!cloakDrag.moved && Math.hypot(dx, dy) < 6) return;
    cloakDrag.moved = true;
    panCloak(cloakDrag.origin.x + dx / cloakZoom.clientWidth, cloakDrag.origin.y + dy / cloakZoom.clientHeight);
});

cloakZoom.addEventListener("lostpointercapture", event => {
    if (cloakDrag?.id === event.pointerId) cloakDrag.id = null;
});

cloakZoom.addEventListener("click", event => {
    if (isGamePaused || cloakInspectedZone === null || (event.detail && cloakDrag?.moved)) return;
    if (cloakOffset) return setCloakZoom(false);
    if (!event.detail || event.target !== cloakZoom) return setCloakZoom(true);
    const rect = cloakZoom.getBoundingClientRect();
    setCloakZoom(true, (event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
});

cloakZoom.addEventListener("keydown", event => {
    if (!cloakOffset || isGamePaused) return;
    if (event.key === "Escape") return setCloakZoom(false);
    const step = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[event.key];
    if (!step) return;
    event.preventDefault();
    panCloak(cloakOffset.x + step[0] / 5, cloakOffset.y + step[1] / 5);
});

function updateCloakInspection() {
    const detail = CLOAK_ZONES[cloakInspectedZone];
    cloakImage.src = CLOAK_ROOM_ASSETS + (detail?.file ?? "room") + ".jpg";
    cloakImage.alt = detail?.name ?? "Выручай-комната";
    cloakZoom.disabled = !detail;
    setCloakZoom(false);
    document.getElementById("cloakQuestion").textContent = detail
        ? "Нажми на деталь, чтобы приблизить. Перетаскивай изображение для осмотра."
        : currentScene.question;
    document.getElementById("cloakZones").classList.toggle("hidden", Boolean(detail));
    document.getElementById("cloakActions").classList.toggle("hidden", !detail);
    showCloakSelection();
}

function showCloakResult(zone) {
    const detail = CLOAK_ZONES[zone];
    if (!detail) return;
    cloakInspectedZone = null;
    cloakZoom.disabled = true;
    setCloakZoom(false);
    cloakImage.src = CLOAK_ROOM_ASSETS + detail.file + ".jpg";
    cloakImage.alt = detail.file === "mirror"
        ? "В зеркале виден край мантии за книгами слева на столе."
        : detail.name;
    const section = document.getElementById("cloakSearch");
    section.classList.add("cloak-result");
    section.classList.toggle("cloak-result-mirror", detail.file === "mirror");
    document.getElementById("cloakZones").classList.add("hidden");
    document.getElementById("cloakActions").classList.add("hidden");
    section.querySelector(".cloak-card").scrollTop = 0;
}

function showCloakSelection() {
    const choice = CLOAK_ZONES[cloakSelectedZone];
    document.getElementById("cloakFeedback").textContent = choice
        ? "Ответ сохранён: " + choice.name + ". Можно изменить до окончания таймера."
        : cloakInspectedZone === null ? "Нажми на участок комнаты, чтобы осмотреть его."
        : "Осматриваешь участок «" + CLOAK_ZONES[cloakInspectedZone].name + "».";
    document.querySelectorAll("#cloakZones button").forEach((button, index) => {
        button.classList.toggle("selected", index === cloakSelectedZone);
    });
}

function renderCloakSearch(scene) {
    stopSnitchFlight();
    for (const id of ["snitchMystery", "visualNovel", "garlandFire", "potionRecipe", "potionNegativeTest", "treeSpell"]) {
        document.getElementById(id)?.classList.add("hidden");
    }
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    document.getElementById("cloakSearch").classList.remove("hidden", "cloak-result", "cloak-result-mirror");
    // Warm the cache for every detail without revealing which one is correct.
    for (const { file } of CLOAK_ZONES) {
        const preview = new Image();
        preview.src = CLOAK_ROOM_ASSETS + file + ".jpg";
    }
    document.getElementById("cloakTitle").textContent = scene.title;
    const zones = document.getElementById("cloakZones");
    zones.replaceChildren();
    CLOAK_ZONES.forEach(({ name }, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cloak-zone";
        button.dataset.revealAnswer = String(index);
        button.textContent = name;
        button.addEventListener("click", () => {
            if (isGamePaused || currentScene?.type !== "cloak_search") return;
            cloakInspectedZone = index;
            updateCloakInspection();
            cloakZoom.focus({ preventScroll: true });
        });
        zones.appendChild(button);
    });
    cloakInspectedZone = null;
    updateCloakInspection();
}

document.getElementById("cloakBack").addEventListener("click", () => {
    const index = cloakInspectedZone;
    cloakInspectedZone = null;
    updateCloakInspection();
    document.getElementById("cloakZones").children[index]?.focus();
});

document.getElementById("cloakConfirm").addEventListener("click", () => {
    if (isGamePaused || currentScene?.type !== "cloak_search" || cloakInspectedZone === null) return;
    if (!sceneTimerEndsAt || Date.now() + serverTimeOffset >= sceneTimerEndsAt) return;
    socket.emit("cloak:answer", { zone: cloakInspectedZone });
});

socket.on("cloak:answer_result", ({ zone }) => {
    if (currentScene?.type !== "cloak_search") return;
    cloakSelectedZone = zone;
    showCloakSelection();
});

let garlandSelectedAnswer = null;
function renderGarlandFire(scene) {
    stopSnitchFlight();
    document.getElementById("snitchMystery")?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    const section = document.getElementById("garlandFire");
    section.classList.remove("hidden");
    document.getElementById("garlandTitle").textContent = scene.title;
    document.getElementById("garlandQuestion").textContent = scene.question;
    const options = document.getElementById("garlandOptions");
    options.replaceChildren();
    const feedback = document.getElementById("garlandFeedback");
    feedback.textContent = garlandSelectedAnswer ? "Заклинание выбрано. До конца времени можно изменить ответ." : "Выбери одно заклинание до окончания таймера.";
    for (const option of scene.options) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "garland-option";
        button.dataset.revealAnswer = option.id;
        button.textContent = option.label;
        button.classList.toggle("selected", garlandSelectedAnswer === option.id);
        button.setAttribute("aria-pressed", String(garlandSelectedAnswer === option.id));
        button.addEventListener("click", () => {
            if (isGamePaused || currentScene?.type !== "garland_fire") return;
            garlandSelectedAnswer = option.id;
            options.querySelectorAll("button").forEach(b => {
                const selected = b === button;
                b.classList.toggle("selected", selected);
                b.setAttribute("aria-pressed", String(selected));
            });
            feedback.textContent = "Заклинание выбрано. До конца времени можно изменить ответ.";
            socket.emit("garland:answer", { answerId: option.id });
        });
        options.appendChild(button);
    }
}
socket.on("garland:answer_result", ({ answerId }) => {
    if (currentScene?.type === "garland_fire") garlandSelectedAnswer = answerId;
});

function drawSnitchTrail(layer, from, x, y) {
    const dx = x - from.x, dy = y - from.y;
    const length = Math.hypot(dx, dy);
    if (length < 2) return;
    const streak = document.createElement("i");
    streak.style.cssText = `left:${from.x}px;top:${from.y}px;width:${length + 1}px;transform:rotate(${Math.atan2(dy, dx)}rad)`;
    layer.append(streak);
    streak.animate([{ opacity: .9 }, { opacity: 0 }], 230).onfinish = () => streak.remove();
    const count = Math.min(7, Math.ceil(length / 32));
    for (let i = 0; i < count; i++) {
        const spark = document.createElement("b");
        const t = (i + Math.random()) / count;
        spark.style.cssText = `left:${from.x + dx * t}px;top:${from.y + dy * t}px`;
        layer.append(spark);
        spark.animate([
            { transform: "scale(1)", opacity: 1 },
            { transform: `translate(${Math.random() * 36 - 18}px, ${Math.random() * 50 - 14}px) scale(0)`, opacity: 0 }
        ], 300 + Math.random() * 240).onfinish = () => spark.remove();
    }
}

function renderSnitchFlight(scene, timer) {
    stopSnitchFlight();
    document.getElementById("snitchMystery")?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    bugSearch?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    document.getElementById("snitchFlight").classList.remove("hidden");
    document.getElementById("snitchFlightHint").textContent = "Поймай снитч, когда он станет зелёным: +" + scene.greenPoints + " очков. Красный: −" + Math.abs(scene.redPoints) + " очков.";

    const arena = document.getElementById("snitchFlightArena");
    const trail = document.createElement("div");
    trail.className = "snitch-trail";
    trail.setAttribute("aria-hidden", "true");
    arena.prepend(trail);
    let previous = null;
    const snitch = document.getElementById("flyingSnitch");
    const img = document.getElementById("flyingSnitchImage");
    const red = "/assets/items/NewYearItems/Snitch_red.png";
    const green = "/assets/items/NewYearItems/Snitch_green.png";
    img.src = red;
    snitch.onclick = (event) => {
        if (!isGamePaused && currentScene?.type === "snitch_flight") {
            const rect = snitch.getBoundingClientRect();
            snitchClickPositions.push({
                x: event.clientX || rect.left + rect.width / 2,
                y: event.clientY || rect.top + rect.height / 2,
                at: Date.now()
            });
            socket.emit("snitch:flight_click");
        }
    };
    flightTimerEndsAt = timer?.endsAt || Date.now() + scene.duration * 1000;
    flightClockOffset = timer?.serverNow ? timer.serverNow - Date.now() : 0;
    let wasGreen = false;
    const update = () => {
        if (currentScene?.type !== "snitch_flight") return;
        const remaining = Math.max(0, flightTimerEndsAt - (Date.now() + flightClockOffset));
        const elapsed = (scene.duration * 1000 - remaining) / 1000;
        const active = !isGamePaused && scene.greenWindows.some(t =>
            elapsed >= t && elapsed < t + scene.greenDurationMs / 1000);
        if (active !== wasGreen) {
            img.src = active ? green : red;
            snitch.classList.toggle("green", active);
            wasGreen = active;
        }
        // Quick, unpredictable darts with brief rests, contained inside the small arena.
        // Keep the Snitch still during green windows so players can click accurately.
        const maxX = Math.max(0, arena.clientWidth - snitch.offsetWidth);
        const maxY = Math.max(0, arena.clientHeight - snitch.offsetHeight);
        const reducedMotion = reducedEffects.matches;
        const hopDuration = 0.52;
        const greenStart = scene.greenWindows.find(t => elapsed >= t && elapsed < t + scene.greenDurationMs / 1000);
        const motionTime = greenStart === undefined ? elapsed : greenStart;
        const hop = Math.floor(motionTime / hopDuration);
        const phase = (motionTime / hopDuration) - hop;
        const randomAt = (step, salt) => {
            const value = Math.sin((step + 1) * 127.1 + salt * 311.7) * 43758.5453;
            return value - Math.floor(value);
        };
        const fromX = hop === 0 ? 0.5 : 0.03 + randomAt(hop - 1, 1) * 0.94;
        const fromY = hop === 0 ? 0.5 : 0.03 + randomAt(hop - 1, 2) * 0.94;
        const toX = 0.03 + randomAt(hop, 1) * 0.94;
        const toY = 0.03 + randomAt(hop, 2) * 0.94;
        // Fast long-range dart followed by a short pause.
        const t = Math.min(1, phase / (0.105 / hopDuration));
        const ease = t * t * (3 - 2 * t);
        const x = reducedMotion ? maxX / 2 : maxX * (fromX + (toX - fromX) * ease);
        const y = reducedMotion ? maxY / 2 : maxY * (fromY + (toY - fromY) * ease);
        const cx = x + snitch.offsetWidth / 2, cy = y + snitch.offsetHeight / 2;
        const now = performance.now();
        if (!reducedMotion && !isGamePaused && !active && previous && now - previous.at < 100) {
            drawSnitchTrail(trail, previous, cx, cy);
        }
        previous = isGamePaused || active ? null : { x: cx, y: cy, at: now };
        snitch.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (remaining > 0) flightAnimationFrame = requestAnimationFrame(update);
    };
    update();
}
socket.on("snitch:flight_result", ({ delta }) => {
    if (currentScene?.type !== "snitch_flight") return;
    const click = snitchClickPositions.shift();
    const snitch = document.getElementById("flyingSnitch");
    const rect = snitch?.getBoundingClientRect();
    const popup = document.createElement("span");
    popup.className = "snitch-score-popup " + (delta > 0 ? "positive" : "negative");
    popup.textContent = delta > 0 ? "+" + delta : String(delta);
    popup.style.left = (click?.x ?? (rect ? rect.left + rect.width / 2 : innerWidth / 2)) + "px";
    popup.style.top = (click?.y ?? (rect ? rect.top + rect.height / 2 : innerHeight / 2)) + "px";
    popup.addEventListener("animationend", () => popup.remove(), { once: true });
    document.body.appendChild(popup);
    setTimeout(() => popup.remove(), 1400);
});

let snitchDialogueIndex = 0;
let snitchTypingTimer = null;
function showSnitchLine(scene) {
    const line = scene.dialogues[snitchDialogueIndex];
    if (!line) return;
    const speaker = document.getElementById("snitchSpeaker");
    const text = document.getElementById("snitchLine");
    const portrait = document.getElementById("snitchPortrait");
    const previous = document.getElementById("snitchPrevious");
    const next = document.getElementById("snitchNext");
    const progress = document.getElementById("snitchProgress");
    speaker.textContent = line.name;
    const portraitFile = VN_ASSETS.characters[line.name];
    portrait.src = portraitFile ? VN_CHAR_BASE + portraitFile : line.image;
    portrait.alt = line.name;
    portrait.onerror = () => { portrait.style.visibility = "hidden"; };
    portrait.style.visibility = "visible";
    progress.textContent = `${snitchDialogueIndex + 1} / ${scene.dialogues.length}`;
    previous.disabled = snitchDialogueIndex === 0;
    next.disabled = snitchDialogueIndex === scene.dialogues.length - 1;
    clearInterval(snitchTypingTimer);
    let index = 0;
    text.textContent = "";
    snitchTypingTimer = setInterval(() => {
        if (isGamePaused) return;
        index = Math.min(index + 4, line.text.length);
        text.textContent = line.text.slice(0, index);
        if (index === line.text.length) clearInterval(snitchTypingTimer);
    }, 18);
    previous.onclick = () => {
        if (isGamePaused || snitchDialogueIndex === 0) return;
        snitchDialogueIndex--;
        showSnitchLine(scene);
    };
    next.onclick = () => {
        if (isGamePaused || snitchDialogueIndex === scene.dialogues.length - 1) return;
        snitchDialogueIndex++;
        showSnitchLine(scene);
    };
}
function renderSnitchMystery(scene, answer = null) {
    const panel = document.getElementById("snitchMystery");
    if (!panel) return;
    savedSnitchAnswer = answer;
    panel.classList.remove("hidden");
    bugSearch?.classList.add("hidden");
    dialoguePanel?.classList.add("hidden");
    charactersLayer?.replaceChildren();
    if (gameBackground) gameBackground.style.backgroundImage = "none";
    const isAnnouncement = scene.type === "snitch_announcement";
    panel.classList.toggle("snitch-announcement", isAnnouncement);
    document.getElementById("snitchTitle").textContent = isAnnouncement ? "" : "Кто украл Золотой Снитч?";
    document.getElementById("snitchDialogue").classList.remove("hidden");
    document.getElementById("snitchVoting").classList.toggle("hidden", isAnnouncement);
    showSnitchLine(scene);
    if (isAnnouncement) return;
    const suspects = document.getElementById("snitchSuspects");
    suspects.replaceChildren();
    for (const suspect of scene.suspects) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "snitch-suspect";
        const img = document.createElement("img");
        img.className = "snitch-suspect-image";
        img.src = suspect.image;
        img.alt = suspect.name;
        img.onerror = () => { img.style.display = "none"; };
        const name = document.createElement("strong");
        name.textContent = suspect.name;
        const check = document.createElement("span");
        check.className = "snitch-check";
        check.textContent = "✓";
        check.setAttribute("aria-hidden", "true");
        button.append(img, name, check);
        button.disabled = isGamePaused;
        button.setAttribute("aria-pressed", String(savedSnitchAnswer === suspect.id));
        if (savedSnitchAnswer === suspect.id) button.classList.add("selected");
        button.addEventListener("click", () => {
            if (isGamePaused) return;
            socket.emit("snitch:answer", { suspectId: suspect.id });
        });
        suspects.appendChild(button);
    }
    document.getElementById("snitchAnswerStatus").textContent = savedSnitchAnswer
        ? "Выбор сохранён. Его можно изменить до окончания таймера."
        : "";
}
socket.on("snitch:answer_saved", ({ suspectId }) => {
    if (currentScene?.type === "snitch_mystery") {
        savedSnitchAnswer = suspectId;
        if (currentScene.novelVoting) {
            document.querySelectorAll("#vnVoteOptions button").forEach(button => {
                const selected = button.dataset.suspect === suspectId;
                button.classList.toggle("selected",selected);
                button.setAttribute("aria-pressed",String(selected));
            });
            document.getElementById("vnVoteStatus").textContent = "Ответ сохранён. Можно изменить до окончания таймера.";
            return;
        }
        const buttons = document.querySelectorAll("#snitchSuspects .snitch-suspect");
        currentScene.suspects.forEach((suspect, i) => {
            if (buttons[i]) {
                buttons[i].disabled = isGamePaused;
                buttons[i].classList.toggle("selected", suspect.id === suspectId);
                buttons[i].setAttribute("aria-pressed", String(suspect.id === suspectId));
            }
        });
        document.getElementById("snitchAnswerStatus").textContent = "Выбор сохранён. Его можно изменить до окончания таймера.";
    }
});

// ==================================================
// GAME STARTED
// ==================================================

socket.on(
    "game:started",
    ({ scene, timer }) => {
        if (observerInLobby && musicContext) observerAudio.classList.add("hidden");
        observerInLobby = false;
        observerAudio.textContent = "Включить озвучку";
        observerLobby.classList.add("hidden");

        console.log(
            "Получена новая сцена:",
            scene
        );

        if (dialoguePanel) {
            dialoguePanel.classList.remove("hidden");
        }
        
        if (bugSearch) {
            bugSearch.classList.add("hidden");
        }

        const enteredScene = currentScene?.id !== scene.id;
        const newChapter = scene.storyScene && currentScene?.storyScene?.number !== scene.storyScene.number;
        bugwartsFx.clear();
        bugwartsFx.countdown(Object.hasOwn(MUSIC_BY_SCENE, scene.id));
        if (newChapter) bugwartsFx.transition(scene.id === "novel-17-restored");
        currentScene = scene;
        garlandSelectedAnswer = null;
        updateScenePresentation(scene);
        stopVoice();
        if (enteredScene) playSceneSound(scene.screen?.entrySound);
        stopSnitchFlight();
        document.getElementById("garlandFire")?.classList.add("hidden");
        document.getElementById("cloakSearch")?.classList.add("hidden");
        document.getElementById("potionRecipe")?.classList.add("hidden");
        document.getElementById("potionNegativeTest")?.classList.add("hidden");
        document.getElementById("treeSpell")?.classList.add("hidden");
        document.getElementById("visualNovel")?.classList.add("hidden");
        if (scene.type === "tree_spell") {
            treeCurrentRole = null;
            document.getElementById("treeSpellInput").value = "";
            document.getElementById("treeHouseAnnouncements").replaceChildren();
        }
        if (scene.type === "potion_negative_test") { negativePotionSelectedIds = []; negativePotionOrder = []; }
        if (potionPhaseInterval) { clearInterval(potionPhaseInterval); potionPhaseInterval = null; }
        if (scene.type === "potion_recipe") potionSelectedIds = [];
        if (scene.type === "garland_fire") garlandSelectedAnswer = null;
        if (scene.type === "cloak_search") cloakSelectedZone = null;

        // Запускаем общий таймер сцены
        if (timer && timer.endsAt) {

            startSceneTimer(
                timer.endsAt,
                timer.serverNow
            );
        
        } else {

            stopSceneTimer();

        }

        // Останавливаем стартовую озвучку
        if (welcomeVoice) {
            welcomeVoice.pause();
            welcomeVoice.currentTime = 0;
        }

        // Скрываем старые экраны
        joinScreen.classList.add("hidden");
        lobbyScreen.classList.add("hidden");
        teamScreen.classList.add("hidden");
        waitingScreen.classList.add("hidden");

        // Показываем игровой экран
        gameScreen.classList.remove("hidden");

        if (scene.novelVoting) {
            hideSceneTransition();
            renderNovelVoting(scene);
            return;
        }
        if (scene.type === "visual_novel") {
            hideSceneTransition();
            renderVisualNovel(scene);
            return;
        }
        if (scene.type === "tree_spell" || scene.type === "tree_recovery") {
            hideSceneTransition();
            renderTreeSpell();
            return;
        }
        if (scene.type === "potion_negative_test") {
            hideSceneTransition();
            renderNegativePotionTest(scene, timer);
            return;
        }
        if (scene.type === "potion_recipe") {
            hideSceneTransition();
            renderPotionRecipe(scene, timer);
            return;
        }
        if (scene.type === "cloak_search") {
            hideSceneTransition();
            renderCloakSearch(scene);
            return;
        }
        if (scene.type === "garland_fire") {
            hideSceneTransition();
            renderGarlandFire(scene);
            return;
        }
        if (scene.type === "snitch_flight") {
            hideSceneTransition();
            renderSnitchFlight(scene, timer);
            return;
        }
        if (scene.type === "snitch_mystery" || scene.type === "snitch_announcement") {
            hideSceneTransition();
            snitchDialogueIndex = 0;
            renderSnitchMystery(scene);
            return;
        }
        document.getElementById("snitchMystery")?.classList.add("hidden");
        if (dialoguePanel) dialoguePanel.classList.remove("hidden");

        // ==========================================
        // BUG SEARCH
        // ==========================================

        if (scene.type === "bug_search") {

            // ------------------------------------------
            // ФОН BUG SEARCH
            // ------------------------------------------
        
            if (
                gameBackground &&
                scene.background
            ) {
        
                gameBackground.style.backgroundImage =
                    `url("${scene.background}")`;
        
            }
        
            // ------------------------------------------
            // УБИРАЕМ ПЕРСОНАЖЕЙ ПРЕДЫДУЩЕЙ СЦЕНЫ
            // ------------------------------------------
        
            if (charactersLayer) {
        
                charactersLayer.innerHTML = "";
        
            }
        
            // ------------------------------------------
            // СКРЫВАЕМ TRANSITION
            // ------------------------------------------
        
            hideSceneTransition();
        
            // ------------------------------------------
            // ЗАПУСКАЕМ BUG SEARCH
            // ------------------------------------------
            renderBugSearchScene(
                scene,
                bugSearch
            );
        
            return;
        }

        // ==========================================
        // ОБЫЧНАЯ СЦЕНА
        // ==========================================

        transitionToScene(
            () => {

                // ----------------------------------
                // ФОН
                // ----------------------------------

                if (
                    gameBackground &&
                    scene.background
                ) {

                    gameBackground.style.backgroundImage =
                        `url("${scene.background}")`;

                }

                // ----------------------------------
                // ПЕРСОНАЖИ
                // ----------------------------------

                if (charactersLayer) {

                    charactersLayer.innerHTML = "";

                    const characters =
                        scene.characters ||
                        (
                            scene.character
                                ? [scene.character]
                                : []
                        );

                    characters.forEach(
                        character => {

                            const characterFrame =
                                document.createElement("div");

                            characterFrame.className =
                                "character-frame";

                            const image =
                                document.createElement("img");

                            image.className =
                                "character-avatar";

                            image.src =
                                character.image;

                            image.alt =
                                character.name || "";

                            const name =
                                document.createElement("div");

                            name.className =
                                "character-frame-name";

                            name.textContent =
                                character.name || "";

                            characterFrame.appendChild(
                                image
                            );

                            characterFrame.appendChild(
                                name
                            );

                            charactersLayer.appendChild(
                                characterFrame
                            );

                        }
                    );

                }

                // ----------------------------------
                // ТЕКСТ
                // ----------------------------------

                if (dialogueText) {

                    dialogueText.textContent =
                        scene.text || "";

                }

                // ----------------------------------
                // ОЗВУЧКА
                // ----------------------------------

                playVoice(
                    scene.voice
                );

                // ==========================================
                // ФИНАЛЬНАЯ СЦЕНА — ПОСЛЕДОВАТЕЛЬНЫЕ ПЕРСОНАЖИ
                // ==========================================

                if (
                    scene.finalCharacters &&
                    charactersLayer
                ) {

                    let index = 0;

                    function showFinalCharacter() {

                        if (
                            index >= scene.finalCharacters.length
                        ) {
                            return;
                        }

                        const character =
                            scene.finalCharacters[index];

                        charactersLayer.innerHTML = "";

                        const characterFrame =
                            document.createElement("div");

                        characterFrame.className =
                            "character-frame";

                        const image =
                            document.createElement("img");

                        image.className =
                            "character-avatar";

                        image.src =
                            character.image;

                        image.alt =
                            character.name || "";

                        const name =
                            document.createElement("div");

                        name.className =
                            "character-frame-name";

                        name.textContent =
                            character.name || "";

                        characterFrame.appendChild(
                            image
                        );

                        characterFrame.appendChild(
                            name
                        );

                        charactersLayer.appendChild(
                            characterFrame
                        );

                        if (dialogueText) {
                            dialogueText.textContent =
                                character.text || "";
                        }

                        playVoice(
                            character.voice
                        );

                        index++;

                        if (character.duration) {

                            setTimeout(
                                showFinalCharacter,
                                character.duration
                            );

                        }

                    }

                    showFinalCharacter();
                }

                // ----------------------------------
                // ВАРИАНТЫ
                // ----------------------------------

                if (choiceButtons) {

                    choiceButtons.innerHTML = "";

                    (scene.choices || []).forEach(
                        choice => {

                            const button =
                                document.createElement(
                                    "button"
                                );

                            button.className =
                                "game-choice-button";

                            button.textContent =
                                choice.text;

                            button.dataset.choiceId =
                                choice.id;

                                button.addEventListener(
                                    "click",
                                    () => {
                                
                                        console.log(
                                            "Выбран вариант:",
                                            choice.id
                                        );
                                
                                        // Показываем, какой вариант выбран
                                        markSelectedButton(
                                            button,
                                            ".choice-buttons"
                                        );
                                
                                        // Блокируем повторное нажатие
                                        const buttons =
                                            choiceButtons.querySelectorAll("button");
                                
                                        buttons.forEach(btn => {
                                            btn.disabled = true;
                                        });
                                
                                        socket.emit(
                                            "player:choice",
                                            {
                                                choiceId:
                                                    choice.id
                                            }
                                        );
                                
                                    }
                                );

                            choiceButtons.appendChild(
                                button
                            );

                        }
                    );

                }

            }
        );

    }
);

// ==================================================
// GAME PAUSED
// ==================================================

socket.on(
    "game:paused",
    ({ gameId }) => {

        console.log(
            "⏸️ Игра поставлена на паузу:",
            gameId
        );

        showGamePause();

    }
);

// ==================================================
// GAME RESUMED
// ==================================================

socket.on(
    "game:resumed",
    ({
        gameId,
        timer,
        voting
    }) => {

        console.log(
            "▶️ Игра продолжена:",
            {
                gameId,
                timer,
                voting
            }
        );

        hideGamePause();

        restoreGameControlsAfterResume();

        if (
            timer &&
            timer.endsAt
        ) {
        
            startSceneTimer(
                timer.endsAt,
                timer.serverNow
            );

        } else if (
            timer &&
            typeof timer.remainingSeconds === "number"
        ) {

            startSceneTimer(
                Date.now() +
                timer.remainingSeconds * 1000
            );

        } else if (
            timer &&
            typeof timer.remainingMs === "number"
        ) {

            startSceneTimer(
                Date.now() +
                timer.remainingMs
            );

        } else {

            stopSceneTimer();

        }

        if (currentScene?.type === "visual_novel" || currentScene?.novelVoting) {
            if (currentScene.screen?.finale) syncFinale(currentScene);
            playNovelBeatVoice(currentScene);
        }
    }
);

// ==================================================
// CHOICE RESULT
// ==================================================

socket.on(
    "player:choice_result",
    ({ choiceId, points }) => {

        console.log(
            "Выбор принят сервером:",
            choiceId,
            `+${points}`
        );

    }
);

// ==================================================
// VOTING FINISHED
// ==================================================

socket.on(
    "voting:finished",
    ({
        voteCounts,
        winner,
        tie
    }) => {

        console.log(
            "Голосование завершено:",
            {
                voteCounts,
                winner,
                tie
            }
        );


        if (!winner) {
            return;
        }


        // ------------------------------------------
        // ИЩЕМ ТЕКСТ ПОБЕДИВШЕГО ВАРИАНТА
        // ------------------------------------------

        const winningChoice =
            currentScene &&
            currentScene.choices
                ? currentScene.choices.find(
                    choice =>
                        choice.id === winner
                )
                : null;


        const winnerText =
            winningChoice
                ? winningChoice.text
                : winner;


        // ------------------------------------------
        // ПОКАЗЫВАЕМ ПЕРЕХОД
        // ------------------------------------------

        showSceneTransition({

            title:
                "ВЫБОР СДЕЛАН",

            text:
                `Победил вариант:\n«${winnerText}»`,

            nextText:
                "Готовимся к следующей сцене..."

        });

    }
);

// ==================================================
// REVOTE STARTED
// ==================================================
socket.on(
    "voting:revote_started",
    ({ tiedChoices, duration, round }) => {

        console.log(
            `Начался ревот (раунд ${round}) – доступны варианты:`,
            tiedChoices
        );

        console.log(
            `Время до окончания ревота: ${duration} сек`
        );

        if (!choiceButtons) {
            return;
        }

        const buttons =
            choiceButtons.querySelectorAll("button");

        buttons.forEach(btn => {

            // Сбрасываем старый выбор
            btn.classList.remove("selected");

            // Снова разрешаем выбирать
            btn.disabled = false;

        });

        const status =
            document.getElementById("teamStatus");

        if (status) {

            status.textContent =
                `Ревот! Выберите один из вариантов: ${
                    tiedChoices.join(", ")
                }`;

        }

    }
);


// ==================================================
// SOCKET DISCONNECT
// ==================================================

socket.on(
    "disconnect",
    () => {

        console.log(
            "Socket отключён"
        );

    }
);

// ==================================================
// PLAYER KICKED
// ==================================================

// ==================================================
// PLAYER KICKED
// ==================================================

socket.on(
    "player:kicked",
    ({ message }) => {
        setBackgroundMusic(null);
        forgetPlayer();

        console.log(
            "Игрок был удалён:",
            message
        );


        // Скрываем все основные экраны

        joinScreen.classList.add(
            "hidden"
        );

        lobbyScreen.classList.add(
            "hidden"
        );

        teamScreen.classList.add(
            "hidden"
        );

        waitingScreen.classList.add(
            "hidden"
        );


        // Показываем экран исключения

        kickedMessage.textContent =
            message ||
            "Вы были удалены из игры администратором.";


        kickedScreen.classList.remove(
            "hidden"
        );


        // Только после отображения экрана
        // отключаем соединение

        setTimeout(
            () => {

                socket.disconnect();

            },
            100
        );

    }
);

returnToStartButton.addEventListener(
    "click",
    () => {

        window.location.href = "/";

    }
);

const pointPluralRules = new Intl.PluralRules("ru");

function renderHouseResults(results, houseScores, container = resultsList, collapsible = false) {
    const houses = Object.keys(HOUSE_NAMES).map(id => ({
        id,
        score: houseScores[id] ?? 0,
        players: results.filter(player => player.house === id)
    })).sort((a, b) => b.score - a.score);
    const contenders = houses.filter(house => house.players.length || house.score !== 0);
    const winners = contenders.filter(house => house.score === contenders[0]?.score);
    if (winners.length) {
        const heading = document.createElement("h2");
        heading.className = "house-results-winner";
        heading.textContent = (winners.length === 1 ? "Победитель — " : "Победители — ") +
            winners.map(house => HOUSE_NAMES[house.id]).join(", ");
        container.appendChild(heading);
    }

    const grid = document.createElement("div");
    grid.className = "house-results-grid";
    const details = document.createElement("section");
    const buttons = [];
    if (collapsible) {
        details.id = "vnAwardDetails";
        details.className = "house-results-card vn-award-details hidden";
        details.tabIndex = 0;
    }
    for (const { id, score, players } of houses) {
        const card = document.createElement("section");
        card.className = "house-results-card";
        card.dataset.house = id;
        const headingId = container.id + "-" + id;
        card.setAttribute("aria-labelledby", headingId);

        const header = document.createElement(collapsible ? "button" : "header");
        header.className = "house-results-header";
        const crest = document.createElement("img");
        crest.src = "/assets/backgrounds/NewYearBG/Faculty/" + HOUSE_CRESTS[id];
        crest.alt = "";
        const heading = document.createElement(collapsible ? "span" : "h3");
        heading.className = "house-results-name";
        heading.id = headingId;
        heading.textContent = HOUSE_NAMES[id];
        const total = document.createElement(collapsible ? "span" : "p");
        total.className = "house-results-total";
        const unit = { one: "очко", few: "очка", many: "очков" }[pointPluralRules.select(score)] || "очков";
        total.textContent = score + " " + unit;
        header.append(crest, heading, total);

        const table = document.createElement("table");
        table.setAttribute("aria-labelledby", headingId);
        const columns = table.createTHead().insertRow();
        for (const label of ["Участник", "Очки"]) {
            const cell = document.createElement("th");
            cell.scope = "col";
            cell.textContent = label;
            columns.appendChild(cell);
        }

        const body = table.createTBody();
        for (const player of players) {
            const row = body.insertRow();
            const name = document.createElement("th");
            name.scope = "row";
            name.textContent = player.nickname;
            row.appendChild(name);
            row.insertCell().textContent = player.score;
        }
        if (!players.length) {
            const empty = body.insertRow().insertCell();
            empty.colSpan = 2;
            empty.textContent = "Нет участников";
        }

        card.appendChild(header);
        if (collapsible) {
            header.type = "button";
            header.setAttribute("aria-controls", details.id);
            header.setAttribute("aria-expanded", "false");
            buttons.push(header);
            header.addEventListener("click", () => {
                const open = header.getAttribute("aria-expanded") !== "true";
                for (const button of buttons) button.setAttribute("aria-expanded", String(open && button === header));
                details.classList.toggle("hidden", !open);
                if (open) {
                    details.dataset.house = id;
                    details.setAttribute("aria-labelledby", headingId);
                    details.replaceChildren(table);
                    details.scrollTop = 0;
                } else {
                    details.replaceChildren();
                }
            });
        } else {
            card.appendChild(table);
        }
        grid.appendChild(card);
    }
    container.appendChild(grid);
    if (collapsible) container.appendChild(details);
    return winners.map(house => house.id);
}

socket.on(
    "game:finished",
    ({ results, houseScores, correctSuspectId }) => {
        bugwartsFx.clear();
        stopVoice();
        setBackgroundMusic(houseScores ? "triumph" : null);
        document.getElementById("miniGameSceneNumber").classList.add("hidden");
        if (houseScores && currentScene?.tournamentResults) {
            stopSceneTimer();
            renderVisualNovel(currentScene, true, true);
            return;
        }

        console.log(
            "Игра завершена. Результаты:",
            results
        );

        // Скрываем игровые экраны
        joinScreen.classList.add("hidden");
        lobbyScreen.classList.add("hidden");
        teamScreen.classList.add("hidden");
        waitingScreen.classList.add("hidden");
        gameScreen.classList.add("hidden");

        // Показываем результаты
        resultsScreen.classList.remove("hidden");

        // Очищаем старый список
        resultsScreen.classList.toggle("house-results", Boolean(houseScores));
        resultsList.replaceChildren();
        if (correctSuspectId === "ron" && !houseScores) {
            const answer = document.createElement("p");
            answer.textContent = "Итак, вор — Рональд Рандомли! Снитч найден и возвращён. Но это только начало! Первое испытание Турнира — поймать снитч!";
            resultsList.appendChild(answer);
            return;
        }

        if (houseScores) {
            renderHouseResults(results || [], houseScores);
            if (correctSuspectId) {
                const answer = document.createElement("p");
                answer.textContent = "Итак, вор — Рональд Рандомли! Снитч найден и возвращён. Но это только начало! Первое испытание Турнира — поймать снитч!";
                resultsList.appendChild(answer);
            }
            return;
        }

        // results уже отсортирован сервером
        results.forEach(
            (player, index) => {

                const row =
                    document.createElement("div");

                row.className =
                    "result-row";

                row.innerHTML = `
                    <span class="result-place">
                        ${index + 1}
                    </span>

                    <span class="result-name">
                        ${player.nickname}
                    </span>

                    <span class="result-score">
                        ${player.score}
                    </span>
                `;

                resultsList.appendChild(row);
            }
        );
    }
);
