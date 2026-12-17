"use strict";

const bugwartsFx = (() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const levels = {};
    const active = new Map();
    const mixer = document.getElementById("audioMixer");
    const switches = {
        music: "bugwarts_musicEnabled",
        voice: "starTestQuest_voiceEnabled",
        effects: "bugwarts_effectsEnabled"
    };
    for (const [channel, switchKey] of Object.entries(switches)) {
        const input = document.getElementById(channel + "Level");
        const button = document.getElementById(channel + "Toggle");
        const output = button.previousElementSibling;
        const storageKey = "bugwarts.volume." + channel;
        const enabled = localStorage.getItem(switchKey) ?? String(channel !== "voice");
        let previous = Number(localStorage.getItem(storageKey)) || Number(input.defaultValue);
        input.value = enabled === "true" && localStorage.getItem(storageKey) !== "0" ? previous : 0;
        function update() {
            const value = input.valueAsNumber;
            levels[channel] = value / 100;
            output.value = value + "%";
            button.textContent = value ? "ВКЛ" : "ВЫКЛ";
            button.setAttribute("aria-pressed", String(value > 0));
        }
        update();
        function commit() {
            update();
            if (input.valueAsNumber) previous = input.valueAsNumber;
            localStorage.setItem(storageKey, String(previous));
            localStorage.setItem(switchKey, String(levels[channel] > 0));
            for (const [audio, kind] of active) {
                if (kind === channel) setLevel(audio, kind);
            }
            mixer.dispatchEvent(new Event("volumechange"));
        }
        input.addEventListener("input", commit);
        button.addEventListener("click", () => {
            input.value = levels[channel] ? 0 : previous;
            commit();
        });
    }

    function setLevel(audio, kind) {
        audio.volume = levels[kind];
        audio.muted = levels[kind] === 0;
    }
    function track(audio, kind) {
        setLevel(audio, kind);
        const release = () => active.delete(audio);
        const playing = () => {
            setLevel(audio, kind);
            active.set(audio, kind);
        };
        audio.addEventListener("playing", playing);
        for (const event of ["pause", "ended", "error"]) audio.addEventListener(event, release);
    }

    let ticking = false;
    let lastSecond = null;
    const clock = document.getElementById("sceneTimer");
    function countdown(enabled) {
        ticking = enabled;
        lastSecond = null;
        clock.classList.remove("urgent");
    }
    function tick(remaining, ctx) {
        if (!ticking || paused) return;
        const second = Math.ceil(remaining / 1000);
        if (second === lastSecond) return;
        lastSecond = second;
        clock.classList.toggle("urgent", second > 0 && second <= 5);
        if (second < 1 || second > 5 || document.hidden) return;
        if (!reduced.matches) clock.animate([
            { transform: "scale(1)" }, { transform: "scale(1.09)" }, { transform: "scale(1)" }
        ], { duration: 330, easing: "ease-out" });
        if (!levels.effects || ctx?.state !== "running") return;
        const tone = ctx.createOscillator(), gain = ctx.createGain();
        tone.frequency.value = second === 1 ? 880 : 587.33;
        const now = ctx.currentTime;
        gain.gain.setValueAtTime(0, now);
        gain.gain.linearRampToValueAtTime(.055 * levels.effects, now + .008);
        gain.gain.exponentialRampToValueAtTime(.00001, now + .26);
        tone.connect(gain).connect(ctx.destination);
        tone.start(now);
        tone.stop(now + .27);
    }

    // Only the active effect owns a canvas. Clocks and input remain independent.
    let cancel = null;
    let paused = false;
    function animate(parent, duration, draw) {
        cancel?.();
        if (reduced.matches || document.hidden) return;
        const canvas = document.createElement("canvas");
        canvas.className = "bugwarts-fx";
        canvas.setAttribute("aria-hidden", "true");
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        parent.append(canvas);
        let frame, elapsed = 0, last = performance.now();
        cancel = () => {
            cancelAnimationFrame(frame);
            canvas.remove();
            cancel = null;
        };
        function paint(now) {
            if (!paused) elapsed += Math.max(0, now - last) / 1000;
            last = now;
            if (elapsed >= duration || reduced.matches || document.hidden) return cancel();
            if (!paused) {
                const w = innerWidth, h = innerHeight;
                const dpr = Math.min(1.5, devicePixelRatio);
                if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
                    canvas.width = Math.round(w * dpr);
                    canvas.height = Math.round(h * dpr);
                }
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.clearRect(0, 0, w, h);
                ctx.save();
                draw(ctx, elapsed, w, h);
                ctx.restore();
            }
            frame = requestAnimationFrame(paint);
        }
        paint(last);
    }

    const sky = () => document.getElementById("visualNovel");
    function transition(restored) {
        const duration = restored ? 1.85 : .7;
        const stars = Array.from({ length: restored ? 130 : 48 }, () => ({
            x: Math.random(), y: Math.random(), size: .6 + Math.random() * 2.4
        }));
        animate(restored ? sky() : document.body, duration, (ctx, time, w, h) => {
            const t = time / duration;
            const x = w / 2, y = h * .38;
            const radius = Math.hypot(w * .5, h * .65);
            if (restored) {
                const wave = ctx.createRadialGradient(x, y, 0, x, y, radius * (1 - (1 - t) ** 3) + 1);
                wave.addColorStop(0, "#ffe08366");
                wave.addColorStop(.74, "#ffcb4922");
                wave.addColorStop(.93, "#fff6b8bf");
                wave.addColorStop(1, "transparent");
                ctx.fillStyle = wave;
                ctx.globalAlpha = 1 - t;
            } else {
                ctx.fillStyle = "#060f22";
                ctx.globalAlpha = .67 * (1 - t) ** 2;
            }
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = "#ffe69b";
            ctx.shadowColor = "#ffb83c";
            ctx.shadowBlur = 7;
            for (const s of stars) {
                const r = radius * (1 - (1 - t) ** 3) * (.2 + .85 * s.y);
                const px = restored ? x + Math.cos(s.x * 6.283) * r : s.x * w + t * 32;
                const py = restored ? y + Math.sin(s.x * 6.283) * r : s.y * h - t * 90;
                ctx.globalAlpha = Math.sin(t * Math.PI) * (.5 + .5 * s.y);
                ctx.fillRect(px - s.size, py, s.size * 2, 1.4);
                ctx.fillRect(px, py - s.size * 1.5, 1.4, s.size * 3);
            }
        });
    }

    function fireworks(winners) {
        const colors = { gryffindor: "#ff6052", slytherin: "#43ffc4", ravenclaw: "#69baff", hufflepuff: "#ffce32" };
        const bursts = Array.from({ length: 10 }, (_, i) => ({
            start: i * .58, x: i % 2 ? .88 : .12, y: .13 + Math.random() * .28,
            color: colors[winners[i % winners.length]] || "#ffdf85",
            sparks: Array.from({ length: 54 }, (_, n) => ({
                angle: n * 2.4, speed: .4 + .6 * Math.random(), life: .85 + Math.random() * .75
            }))
        }));
        animate(sky(), 7.5, (ctx, time, w, h) => {
            ctx.globalCompositeOperation = "lighter";
            ctx.lineCap = "round";
            ctx.lineWidth = 2;
            for (const burst of bursts) {
                const age = time - burst.start;
                if (age < 0 || age > 1.6) continue;
                const x = burst.x * w, y = burst.y * h;
                const scale = Math.min(w * .28, h * .27);
                ctx.shadowColor = burst.color;
                ctx.shadowBlur = 5;
                for (const spark of burst.sparks) {
                    if (age >= spark.life) continue;
                    const vx = Math.cos(spark.angle) * spark.speed * scale;
                    const vy = Math.sin(spark.angle) * spark.speed * scale;
                    ctx.strokeStyle = spark.speed < .65 ? "#fff0ab" : burst.color;
                    ctx.globalAlpha = (1 - age / spark.life) ** 1.3;
                    ctx.beginPath();
                    for (const t of [Math.max(0, age - .085), age]) {
                        const distance = 1 - Math.exp(-2.2 * t);
                        ctx.lineTo(x + vx * distance, y + vy * distance + scale * .32 * t * t);
                    }
                    ctx.stroke();
                }
            }
        });
    }
    return { levels, track, countdown, tick, transition, fireworks,
        clear() { cancel?.(); countdown(false); },
        pause(value) {
            paused = value;
        }
    };
})();
