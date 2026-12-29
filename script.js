"use strict";

const audio = document.getElementById("audioPlayer");
const fileInput = document.getElementById("fileInput");
const folderInput = document.getElementById("folderInput");
const songList = document.getElementById("songList");
const searchInput = document.getElementById("searchInput");

const DB_NAME = "VibeWaveMusicDB";
const DB_VERSION = 1;
const STORE_NAME = "audioFiles";
const META_KEY = "vibewave_metadata_v1";

let songs = [];
let selectedGenre = "All";
let selectedMood = "All";
let currentView = "discover";
let currentSongId = null;
let searchTerm = "";
let shuffle = false;
let repeat = false;
let isSeeking = false;
let toastTimer = null;

const favorites = new Set();
const playCounts = new Map();
const objectUrls = new Map();

let nextId = 1;
let db = null;

const genreColors = {
    Tamil: "#b45309",
    Hindi: "#be185d",
    English: "#1d4ed8",
    Melody: "#047857",
    Romantic: "#9d174d",
    "Hip-Hop": "#6d28d9",
    Classical: "#a16207",
    Other: "#5b21b6"
};

const moodEmojis = {
    Happy: "😊",
    Sad: "🌧️",
    Mixed: "🎭",
    Relaxed: "🌿",
    Energetic: "⚡"
};

// ==========================================
// NOTIFICATION
// ==========================================

function showToast(message) {
    const toast = document.getElementById("toast");

    toast.textContent = message;
    toast.classList.add("show");

    clearTimeout(toastTimer);

    toastTimer = setTimeout(() => {
        toast.classList.remove("show");
    }, 2600);
}

// ==========================================
// BASIC FUNCTIONS
// ==========================================

function escapeHTML(value) {
    return String(value).replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#039;"
    })[char]);
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return "0:00";
    }

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);

    return `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}

function getCurrentSong() {
    return songs.find(song => song.id === currentSongId) || null;
}

// ==========================================
// INDEXED DATABASE
// ==========================================

function openDatabase() {
    return new Promise((resolve, reject) => {

        if (!("indexedDB" in window)) {
            reject(new Error("IndexedDB is not supported."));
            return;
        }

        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = event => {

            const database = event.target.result;

            if (!database.objectStoreNames.contains(STORE_NAME)) {
                database.createObjectStore(STORE_NAME, {
                    keyPath: "id"
                });
            }
        };

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function dbRequest(mode, action) {
    return new Promise((resolve, reject) => {

        const transaction = db.transaction(STORE_NAME, mode);
        const store = transaction.objectStore(STORE_NAME);
        const request = action(store);

        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function saveAudioFile(id, file) {
    await dbRequest("readwrite", store => store.put({
        id,
        file
    }));
}

async function getSavedAudioFile(id) {
    const record = await dbRequest("readonly", store => store.get(id));

    return record ? record.file : null;
}

async function deleteSavedAudioFile(id) {
    await dbRequest("readwrite", store => store.delete(id));
}

// ==========================================
// SAVE MUSIC INFORMATION
// ==========================================

function saveMetadata() {

    const metadata = {
        nextId,

        songs: songs.map(song => ({
            id: song.id,
            title: song.title,
            artist: song.artist,
            genre: song.genre,
            mood: song.mood,
            name: song.name,
            size: song.size,
            lastModified: song.lastModified,
            duration: song.duration
        })),

        favorites: [...favorites],
        playCounts: [...playCounts]
    };

    try {

        localStorage.setItem(
            META_KEY,
            JSON.stringify(metadata)
        );

    } catch (error) {

        console.warn("Could not save music metadata.", error);

        showToast("Browser storage is full.");
    }
}

// ==========================================
// GENRE CLASSIFICATION
// ==========================================

function detectGenre(filename) {

    const name = filename.toLowerCase();

    const rules = [

        ["Tamil", /\btamil\b|\bkollywood\b|\banirudh\b|\byuvan\b|\bilaiyaraja\b|\bilayaraja\b|\barr\b|\bsid sriram\b/],

        ["Hindi", /\bhindi\b|\bbollywood\b|\barijit\b|\bshreya\b|\bsonu nigam\b/],

        ["Hip-Hop", /\bhip.?hop\b|\brap\b|\btrap\b|\bdrill\b/],

        ["Classical", /\bclassical\b|\bcarnatic\b|\bhindustani\b|\binstrumental\b/],

        ["Romantic", /\bromantic\b|\blove song\b|\bkaadhal\b|\bkadhal\b|\bpyaar\b/],

        ["Melody", /\bmelody\b|\bmelodic\b|\bacoustic\b|\bslow song\b/],

        ["English", /\benglish\b|\bpop\b|\brock\b|\bjazz\b|\bed sheeran\b|\btaylor swift\b/]

    ];

    for (const [genre, pattern] of rules) {

        if (pattern.test(name)) {
            return genre;
        }
    }

    return "Other";
}

// ==========================================
// MOOD CLASSIFICATION - AI FEATURE
// ==========================================

function detectMood(filename) {

    const name = String(filename || "").toLowerCase();

    const rules = [

        ["Sad", /\b(sad|heartbreak|breakup|sorrow|lonely|crying|sogam|pain|tears)\b/],

        ["Happy", /\b(happy|joy|cheerful|feel.?good|celebration|party|fun|smile)\b/],

        ["Relaxed", /\b(relax|relaxed|calm|peaceful|meditation|sleep|ambient|chill)\b/],

        ["Energetic", /\b(energetic|energy|workout|power|dance|upbeat|fast.?beat|mass|hype)\b/]

    ];

    for (const [mood, pattern] of rules) {

        if (pattern.test(name)) {
            return mood;
        }
    }

    return "Mixed";
}

// ==========================================
// ANALYSE ACTUAL AUDIO
// ==========================================

async function classifySongMood(file, title) {

    const filenameMood = detectMood(title || file.name);

    if (filenameMood !== "Mixed") {
        return filenameMood;
    }

    let context;

    try {

        const AudioContextClass =
            window.AudioContext || window.webkitAudioContext;

        if (!AudioContextClass) {
            return "Mixed";
        }

        context = new AudioContextClass();

        const buffer = await context.decodeAudioData(
            await file.arrayBuffer()
        );

        const channel = buffer.getChannelData(0);

        if (!channel.length) {
            return "Mixed";
        }

        // Analyse up to five different sections of the song.

        const sectionCount = Math.min(
            5,
            Math.max(1, Math.floor(buffer.duration / 12))
        );

        const sectionLength = Math.max(
            1,
            Math.floor(channel.length / sectionCount)
        );

        const features = [];

        for (let section = 0; section < sectionCount; section++) {

            const start = section * sectionLength;

            const end = section === sectionCount - 1
                ? channel.length
                : Math.min(channel.length, start + sectionLength);

            const stride = Math.max(
                1,
                Math.floor((end - start) / 12000)
            );

            let sumSquares = 0;
            let crossings = 0;
            let count = 0;

            let previous = channel[start] || 0;

            for (let i = start; i < end; i += stride) {

                const value = channel[i];

                sumSquares += value * value;

                if (
                    (value >= 0 && previous < 0) ||
                    (value < 0 && previous >= 0)
                ) {
                    crossings++;
                }

                previous = value;
                count++;
            }

            features.push({

                rms: Math.sqrt(
                    sumSquares / Math.max(1, count)
                ),

                crossingRate:
                    crossings / Math.max(1, count)

            });
        }

        const average = key =>

            features.reduce(
                (total, item) => total + item[key],
                0
            ) / features.length;

        const rms = average("rms");
        const brightness = average("crossingRate");

        // Mood estimation based on audio characteristics.

        if (rms >= 0.18 && brightness >= 0.055) {
            return "Energetic";
        }

        if (rms <= 0.075 && brightness <= 0.045) {
            return "Relaxed";
        }

        if (rms >= 0.12 && brightness >= 0.045) {
            return "Happy";
        }

        if (rms <= 0.12) {
            return "Sad";
        }

        return "Mixed";

    } catch (error) {

        console.warn(
            "Audio mood analysis unavailable.",
            error
        );

        return filenameMood;

    } finally {

        if (context && context.close) {
            await context.close().catch(() => {});
        }
    }
}

// ==========================================
// FILTER SONGS
// ==========================================

function getVisibleSongs() {

    return songs.filter(song => {

        const genreMatch =
            selectedGenre === "All" ||
            song.genre === selectedGenre;

        const moodMatch =
            selectedMood === "All" ||
            selectedMood === "Mixed" ||
            song.mood === selectedMood;

        const viewMatch =
            currentView !== "favorites" ||
            favorites.has(song.id);

        const query = searchTerm;

        const searchMatch =
            !query ||
            `${song.title} ${song.artist} ${song.genre} ${song.mood} ${song.name}`
                .toLowerCase()
                .includes(query);

        return (
            genreMatch &&
            moodMatch &&
            viewMatch &&
            searchMatch
        );
    });
}

// ==========================================
// UPDATE BUTTONS
// ==========================================

function updateActiveButtons() {

    document.querySelectorAll("[data-genre]").forEach(button => {

        button.classList.toggle(
            "active",
            selectedGenre !== "All" &&
            button.dataset.genre === selectedGenre
        );
    });

    document.querySelectorAll("[data-mood]").forEach(button => {

        button.classList.toggle(
            "active",
            selectedMood !== "All" &&
            button.dataset.mood === selectedMood
        );
    });

    document.querySelectorAll(".nav-item").forEach(button => {

        button.classList.toggle(
            "active",
            button.dataset.view === currentView
        );
    });
}

// ==========================================
// UPDATE HEADING
// ==========================================

function updateHeading() {

    const heading = document.getElementById("musicHeading");

    if (currentView === "favorites") {

        heading.textContent = "Your favorites";

    } else if (selectedMood !== "All") {

        heading.textContent =
            selectedMood === "Mixed"
                ? "Mixed mood · All music"
                : `${selectedMood} music`;

    } else if (selectedGenre !== "All") {

        heading.textContent = `${selectedGenre} music`;

    } else if (currentView === "library") {

        heading.textContent = "Your music library";

    } else {

        heading.textContent = "Your music library";
    }
}

// ==========================================
// DISPLAY SONGS
// ==========================================

function renderSongs() {

    const visible = getVisibleSongs();

    updateActiveButtons();
    updateHeading();

    document.getElementById("songCount").textContent =
        `${visible.length} ${visible.length === 1 ? "song" : "songs"}`;

    if (!visible.length) {

        songList.innerHTML = `

            <div class="empty-state">

                <div class="empty-icon">♫</div>

                <h3>
                    ${songs.length
                        ? "No matching songs"
                        : "Your music journey starts here"}
                </h3>

                <p>
                    ${songs.length
                        ? "Try another genre, mood or search term."
                        : "Import songs from your computer to start listening."}
                </p>

                <button class="primary-btn" id="emptyUploadBtn">
                    ＋ Import music
                </button>

            </div>
        `;

        document.getElementById("emptyUploadBtn")
            .addEventListener("click", () => {

                fileInput.click();

            });

        return;
    }

    songList.innerHTML = visible.map((song, index) => {

        const isPlaying = song.id === currentSongId;

        const liked = favorites.has(song.id);

        const color =
            genreColors[song.genre] || genreColors.Other;

        return `

            <div class="song-row ${isPlaying ? "playing" : ""}">

                <span class="song-number">
                    ${isPlaying && !audio.paused ? "♫" : index + 1}
                </span>

                <div class="song-main">

                    <button
                        class="song-cover"
                        data-play="${song.id}"
                        style="background:linear-gradient(135deg,${color},#211632)"
                        aria-label="Play ${escapeHTML(song.title)}">

                        ${isPlaying && !audio.paused ? "Ⅱ" : "▶"}

                    </button>

                    <div class="song-meta">

                        <strong>
                            ${escapeHTML(song.title)}
                        </strong>

                        <small>
                            ${escapeHTML(song.artist)}
                        </small>

                    </div>

                </div>

                <span class="song-genre">
                    ${escapeHTML(song.genre)}
                </span>

                <span class="song-mood" title="${escapeHTML(song.mood)}">

                    ${moodEmojis[song.mood] || "🎵"}

                    ${escapeHTML(song.mood)}

                </span>

                <button
                    class="song-action ${liked ? "liked" : ""}"
                    data-favorite="${song.id}"
                    aria-label="${liked ? "Remove from" : "Add to"} favorites">

                    ${liked ? "♥" : "♡"}

                </button>

            </div>
        `;

    }).join("");
}

// ==========================================
// UPLOAD MUSIC
// ==========================================

async function addFiles(fileCollection) {

    const files = Array.from(fileCollection).filter(file =>

        file.type.startsWith("audio/") ||

        /\.(mp3|wav|ogg|m4a|aac|flac|opus|webm)$/i.test(file.name)

    );

    if (!files.length) {

        showToast("No supported audio files found.");

        return;
    }

    let added = 0;
    let failed = 0;

    for (const file of files) {

        const duplicate = songs.some(song =>

            song.name === file.name &&
            song.size === file.size &&
            song.lastModified === file.lastModified

        );

        if (duplicate) continue;

        const id = nextId++;

        const title = file.name.replace(/\.[^/.]+$/, "");

        try {

            await saveAudioFile(id, file);

        } catch (error) {

            console.error("Could not save audio file.", error);

            failed++;

            continue;
        }

        const url = URL.createObjectURL(file);

        objectUrls.set(id, url);

        // Automatically classify song mood.

        const mood = await classifySongMood(file, title);

        songs.push({

            id,

            title,

            artist: "Local music",

            genre: detectGenre(title),

            mood,

            name: file.name,

            size: file.size,

            lastModified: file.lastModified,

            duration: 0,

            url

        });

        added++;
    }

    saveMetadata();

    renderSongs();

    updateRecommendations();

    if (added) {

        showToast(
            `Added ${added} ${added === 1 ? "song" : "songs"} to your library.`
        );

    } else if (!failed) {

        showToast("These songs are already in your library.");
    }

    if (failed) {

        showToast(
            `${failed} file(s) could not be saved. Check available browser storage.`
        );
    }
}

// ==========================================
// PLAY SONG
// ==========================================

async function playSong(id) {

    const song = songs.find(item => item.id === Number(id));

    if (!song) return;

    try {

        if (currentSongId !== song.id || !audio.src) {

            currentSongId = song.id;

            let url = objectUrls.get(song.id);

            if (!url) {

                const file = await getSavedAudioFile(song.id);

                if (!file) {

                    showToast(
                        "Audio file missing. Please import this song again."
                    );

                    return;
                }

                url = URL.createObjectURL(file);

                objectUrls.set(song.id, url);
            }

            audio.src = url;

            audio.load();
        }

        await audio.play();

        playCounts.set(
            song.id,
            (playCounts.get(song.id) || 0) + 1
        );

        saveMetadata();

        updatePlayer();

        renderSongs();

        updateRecommendations();

    } catch (error) {

        console.error("Playback error:", error);

        updatePlayer();

        showToast(
            "Could not play this file. Try another audio format."
        );
    }
}

// ==========================================
// PLAYER DISPLAY
// ==========================================

function updatePlayer() {

    const song = getCurrentSong();

    document.getElementById("playerTitle").textContent =
        song ? song.title : "No song playing";

    document.getElementById("playerArtist").textContent =
        song
            ? `${song.artist} · ${song.genre} · ${song.mood}`
            : "Add music to get started";

    document.getElementById("playerCover").textContent =
        song ? "♫" : "♪";

    const favoriteButton =
        document.getElementById("playerFavorite");

    favoriteButton.textContent =
        song && favorites.has(song.id) ? "♥" : "♡";

    favoriteButton.classList.toggle(
        "liked",
        Boolean(song && favorites.has(song.id))
    );

    document.getElementById("playBtn").textContent =
        audio.paused ? "▶" : "Ⅱ";

    document.getElementById("currentTime").textContent =
        formatTime(audio.currentTime);

    document.getElementById("duration").textContent =
        formatTime(audio.duration);

    if (!isSeeking) {

        document.getElementById("progressBar").value =

            Number.isFinite(audio.duration) && audio.duration > 0

                ? (audio.currentTime / audio.duration) * 1000

                : 0;
    }
}

// ==========================================
// FAVOURITES
// ==========================================

function toggleFavorite(id) {

    id = Number(id);

    if (favorites.has(id)) {

        favorites.delete(id);

        showToast("Removed from favorites.");

    } else {

        favorites.add(id);

        showToast("Added to favorites.");
    }

    saveMetadata();

    renderSongs();

    updatePlayer();

    updateRecommendations();
}

// ==========================================
// NEXT SONG
// ==========================================

function nextSong() {

    const pool =
        getVisibleSongs().length
            ? getVisibleSongs()
            : songs;

    if (!pool.length) return;

    let index = pool.findIndex(
        song => song.id === currentSongId
    );

    if (shuffle && pool.length > 1) {

        const choices = pool.filter(
            song => song.id !== currentSongId
        );

        const choice =
            choices[Math.floor(Math.random() * choices.length)];

        playSong(choice.id);

        return;
    }

    index = (index + 1 + pool.length) % pool.length;

    playSong(pool[index].id);
}

// ==========================================
// PREVIOUS SONG
// ==========================================

function previousSong() {

    const pool =
        getVisibleSongs().length
            ? getVisibleSongs()
            : songs;

    if (!pool.length) return;

    if (audio.currentTime > 3) {

        audio.currentTime = 0;

        return;
    }

    let index = pool.findIndex(
        song => song.id === currentSongId
    );

    index = (index - 1 + pool.length) % pool.length;

    playSong(pool[index].id);
}

// ==========================================
// SELECT GENRE
// ==========================================

function selectGenre(genre) {

    selectedGenre = genre;

    selectedMood = "All";

    currentView = "discover";

    renderSongs();

    document.getElementById("musicSection").scrollIntoView({

        behavior: "smooth",

        block: "start"

    });
}

// ==========================================
// SELECT MOOD
// ==========================================

function selectMood(mood) {

    selectedMood = mood;

    selectedGenre = "All";

    currentView = "discover";

    renderSongs();

    document.getElementById("musicSection").scrollIntoView({

        behavior: "smooth",

        block: "start"

    });

    // Find songs matching the selected mood.

    const matches = songs.filter(song => song.mood === mood);

    if (!matches.length) {

        showToast(
            `No ${mood.toLowerCase()} songs found. Add more music or try another mood.`
        );

        return;
    }

    // Avoid playing the same song if alternatives exist.

    const choices = matches.filter(
        song => song.id !== currentSongId
    );

    const pool = choices.length ? choices : matches;

    // Randomly select a matching song.

    const selected =
        pool[Math.floor(Math.random() * pool.length)];

    // Automatically play the song.

    playSong(selected.id);

    showToast(
        `VibeWave selected a ${mood.toLowerCase()} song for your mood.`
    );
}

// ==========================================
// PERSONALIZED RECOMMENDATIONS
// ==========================================

function updateRecommendations() {

    const title =
        document.getElementById("recommendationTitle");

    const text =
        document.getElementById("recommendationText");

    if (!songs.length) {

        title.textContent = "Your music, your mood";

        text.textContent =
            "Import music to get recommendations from your own collection.";

        return;
    }

    const scores = {};

    for (const [id, count] of playCounts.entries()) {

        const song = songs.find(item => item.id === id);

        if (song) {

            scores[song.genre] =
                (scores[song.genre] || 0) + count;
        }
    }

    for (const id of favorites) {

        const song = songs.find(item => item.id === id);

        if (song) {

            scores[song.genre] =
                (scores[song.genre] || 0) + 3;
        }
    }

    const favoriteSongs = songs.filter(
        song => favorites.has(song.id)
    );

    if (favoriteSongs.length) {

        const moodCounts = {};

        favoriteSongs.forEach(song => {

            moodCounts[song.mood] =
                (moodCounts[song.mood] || 0) + 1;

        });

        const preferredMood = Object.entries(moodCounts)

            .sort((a, b) => b[1] - a[1])[0][0];

        title.textContent =
            `${moodEmojis[preferredMood] || "♫"} Your ${preferredMood} collection`;

        text.textContent =
            `You have ${favoriteSongs.length} favorite songs. Explore more ${preferredMood.toLowerCase()} music from your collection.`;

        return;
    }

    const preferredGenre = Object.entries(scores)

        .sort((a, b) => b[1] - a[1])[0];

    if (preferredGenre) {

        title.textContent =
            `More ${preferredGenre[0]} for you`;

        text.textContent =
            "This suggestion uses your local listening activity and favorites. Add more favorites to personalize it further.";

    } else {

        title.textContent =
            "Your next favorite is waiting";

        text.textContent =
            "Play songs and mark favorites to personalize your music discovery.";
    }
}

// ==========================================
// RESTORE SAVED MUSIC
// ==========================================

function restoreMetadata(metadata) {

    nextId = Number(metadata.nextId) || 1;

    favorites.clear();

    (metadata.favorites || []).forEach(id => {

        favorites.add(Number(id));

    });

    playCounts.clear();

    (metadata.playCounts || []).forEach(([id, count]) => {

        playCounts.set(
            Number(id),
            Number(count) || 0
        );

    });

    songs = (metadata.songs || []).map(song => ({

        ...song,

        id: Number(song.id),

        url: null

    }));

    if (songs.length) {

        nextId = Math.max(
            nextId,
            ...songs.map(song => song.id + 1)
        );
    }
}

// ==========================================
// INITIALIZE APPLICATION
// ==========================================

async function initialize() {

    try {

        db = await openDatabase();

        const raw = localStorage.getItem(META_KEY);

        if (raw) {

            restoreMetadata(JSON.parse(raw));

            for (const song of songs) {

                try {

                    const file =
                        await getSavedAudioFile(song.id);

                    if (file) {

                        const url = URL.createObjectURL(file);

                        objectUrls.set(song.id, url);

                        song.url = url;

                        song.mood =
                            await classifySongMood(file, song.title);
                    }

                } catch (error) {

                    console.warn(
                        "Could not restore audio file.",
                        error
                    );
                }
            }

            songs = songs.filter(
                song => Boolean(song.url)
            );

            saveMetadata();
        }

    } catch (error) {

        console.warn(
            "Persistent storage is unavailable.",
            error
        );

        showToast(
            "Persistent storage unavailable. Music may not survive a browser restart."
        );
    }

    renderSongs();

    updatePlayer();

    updateRecommendations();
}

// ==========================================
// UPLOAD BUTTONS
// ==========================================

document.getElementById("uploadBtn")
    .addEventListener("click", () => fileInput.click());

document.getElementById("addSongBtn")
    .addEventListener("click", () => fileInput.click());

document.getElementById("folderBtn")
    .addEventListener("click", () => folderInput.click());

// Upload individual songs.

fileInput.addEventListener("change", async event => {

    await addFiles(event.target.files);

    fileInput.value = "";
});

// Upload music folder.

folderInput.addEventListener("change", async event => {

    await addFiles(event.target.files);

    folderInput.value = "";
});

// ==========================================
// GENRE BUTTONS
// ==========================================

document.querySelectorAll("[data-genre]").forEach(button => {

    button.addEventListener("click", () => {

        selectGenre(button.dataset.genre);

    });
});

document.getElementById("allGenresBtn")
    .addEventListener("click", () => {

        selectGenre("All");

    });

// ==========================================
// MOOD BUTTONS
// ==========================================

document.querySelectorAll("[data-mood]").forEach(button => {

    button.addEventListener("click", () => {

        selectMood(button.dataset.mood);

    });
});

// ==========================================
// NAVIGATION
// ==========================================

document.querySelectorAll("[data-view]").forEach(button => {

    button.addEventListener("click", () => {

        currentView = button.dataset.view;

        selectedGenre = "All";

        selectedMood = "All";

        renderSongs();

        document.getElementById("musicSection").scrollIntoView({

            behavior: "smooth",

            block: "start"

        });
    });
});

// ==========================================
// SEARCH
// ==========================================

searchInput.addEventListener("input", event => {

    searchTerm = event.target.value.trim().toLowerCase();

    renderSongs();
});

// ==========================================
// SONG LIST ACTIONS
// ==========================================

songList.addEventListener("click", event => {

    const playButton =
        event.target.closest("[data-play]");

    const favoriteButton =
        event.target.closest("[data-favorite]");

    if (playButton) {

        const id = Number(playButton.dataset.play);

        if (currentSongId === id) {

            if (audio.paused) {

                audio.play().catch(() => {

                    showToast("Could not resume playback.");

                });

            } else {

                audio.pause();
            }

            updatePlayer();

            renderSongs();

        } else {

            playSong(id);
        }
    }

    if (favoriteButton) {

        toggleFavorite(favoriteButton.dataset.favorite);

    }
});

// ==========================================
// MAIN PLAYER CONTROLS
// ==========================================

document.getElementById("playBtn")
    .addEventListener("click", () => {

        if (!getCurrentSong()) {

            const first =
                getVisibleSongs()[0] || songs[0];

            if (first) {

                playSong(first.id);

            } else {

                fileInput.click();
            }

            return;
        }

        if (audio.paused) {

            audio.play().catch(() => {

                showToast("Could not resume playback.");

            });

        } else {

            audio.pause();
        }
    });

document.getElementById("nextBtn")
    .addEventListener("click", nextSong);

document.getElementById("previousBtn")
    .addEventListener("click", previousSong);

// ==========================================
// SHUFFLE
// ==========================================

document.getElementById("shuffleBtn")
    .addEventListener("click", event => {

        shuffle = !shuffle;

        event.currentTarget.style.color =
            shuffle ? "#c4b5fd" : "";

        showToast(
            shuffle ? "Shuffle enabled." : "Shuffle disabled."
        );
    });

// ==========================================
// REPEAT
// ==========================================

document.getElementById("repeatBtn")
    .addEventListener("click", event => {

        repeat = !repeat;

        audio.loop = repeat;

        event.currentTarget.style.color =
            repeat ? "#c4b5fd" : "";

        showToast(
            repeat ? "Repeat enabled." : "Repeat disabled."
        );
    });

// ==========================================
// PLAYER FAVOURITE
// ==========================================

document.getElementById("playerFavorite")
    .addEventListener("click", () => {

        const song = getCurrentSong();

        if (song) {

            toggleFavorite(song.id);

        } else {

            showToast("Play a song first.");
        }
    });

// ==========================================
// PLAYBACK PROGRESS
// ==========================================

audio.addEventListener("loadedmetadata", () => {

    const song = getCurrentSong();

    if (song && Number.isFinite(audio.duration)) {

        song.duration = audio.duration;

        saveMetadata();

        renderSongs();
    }

    updatePlayer();
});

audio.addEventListener("timeupdate", updatePlayer);

audio.addEventListener("play", () => {

    updatePlayer();

    renderSongs();
});

audio.addEventListener("pause", () => {

    updatePlayer();

    renderSongs();
});

audio.addEventListener("ended", () => {

    if (!repeat) {

        nextSong();
    }
});

audio.addEventListener("error", () => {

    updatePlayer();
});

// ==========================================
// SEEKING
// ==========================================

const progressBar =
    document.getElementById("progressBar");

progressBar.addEventListener("input", () => {

    isSeeking = true;
});

progressBar.addEventListener("change", event => {

    if (
        Number.isFinite(audio.duration) &&
        audio.duration > 0
    ) {

        audio.currentTime =
            (Number(event.target.value) / 1000) * audio.duration;
    }

    isSeeking = false;

    updatePlayer();
});

// ==========================================
// VOLUME
// ==========================================

document.getElementById("volumeBar")
    .addEventListener("input", event => {

        audio.volume = Number(event.target.value);

    });

audio.volume = 0.8;

// ==========================================
// EXPLORE BUTTON
// ==========================================

document.getElementById("exploreBtn")
    .addEventListener("click", () => {

        document.getElementById("genreSection").scrollIntoView({

            behavior: "smooth",

            block: "start"

        });
    });

// ==========================================
// RECOMMENDATION BUTTON
// ==========================================

document.getElementById("recommendBtn")
    .addEventListener("click", () => {

        if (!songs.length) {

            fileInput.click();

            return;
        }

        const candidates = songs.filter(
            song => song.id !== currentSongId
        );

        const pool = candidates.length
            ? candidates
            : songs;

        const recommendation = pool.sort((a, b) => {

            const scoreA =
                (playCounts.get(a.id) || 0) +
                (favorites.has(a.id) ? 3 : 0);

            const scoreB =
                (playCounts.get(b.id) || 0) +
                (favorites.has(b.id) ? 3 : 0);

            return scoreA - scoreB;

        })[0];

        if (recommendation) {

            playSong(recommendation.id);

        }
    });

// ==========================================
// CLEAN UP
// ==========================================

window.addEventListener("beforeunload", () => {

    for (const url of objectUrls.values()) {

        URL.revokeObjectURL(url);

    }
});

// ==========================================
// START APPLICATION
// ==========================================

initialize();