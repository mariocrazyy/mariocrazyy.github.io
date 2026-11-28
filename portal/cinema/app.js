import { auth, googleProvider, signInWithPopup, signOut, onAuthStateChanged }
    from './firebase-config.js';
import { joinRoom, createRoom, leaveRoom } from './room.js';

const screens = {
    auth:  document.getElementById('authScreen'),
    lobby: document.getElementById('lobbyScreen'),
    room:  document.getElementById('roomScreen')
};

function show(screen) {
    Object.values(screens).forEach(s => s.classList.add('hidden'));
    screens[screen].classList.remove('hidden');
}

// auth state
onAuthStateChanged(auth, user => {
    if (user) {
        document.getElementById('userAvatar').src = user.photoURL || '';
        document.getElementById('userName').textContent = user.displayName || user.email;
        show('lobby');
    } else {
        show('auth');
    }
});

// google login
document.getElementById('googleBtn').addEventListener('click', async () => {
    try { await signInWithPopup(auth, googleProvider); }
    catch (e) { console.error(e); }
});

// sign out
document.getElementById('signOutBtn').addEventListener('click', async () => {
    await leaveRoom();
    await signOut(auth);
});

// create room
document.getElementById('createRoomBtn').addEventListener('click', async () => {
    const user = auth.currentUser;
    if (!user) return;
    const code = Math.random().toString(36).substring(2, 8).toUpperCase();
    await createRoom(code, user);
    enterRoomScreen(code);
});

// join room
document.getElementById('joinRoomBtn').addEventListener('click', async () => {
    const code = document.getElementById('roomCodeInput').value.trim().toUpperCase();
    if (!code) return;
    const user = auth.currentUser;
    if (!user) return;
    const ok = await joinRoom(code, user);
    if (ok) enterRoomScreen(code);
    else alert('Room not found');
});

// copy code
document.getElementById('copyCodeBtn').addEventListener('click', () => {
    navigator.clipboard.writeText(document.getElementById('roomCodeDisplay').textContent);
});

// leave room
document.getElementById('leaveRoomBtn').addEventListener('click', async () => {
    await leaveRoom();
    show('lobby');
});

// search
document.getElementById('searchBtn').addEventListener('click', searchTitles);
document.getElementById('searchInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') searchTitles();
});

// FILL: get free TMDB key at https://www.themoviedb.org/settings/api
const TMDB_KEY = 'FILL_TMDB_API_KEY';

async function searchTitles() {
    const q = document.getElementById('searchInput').value.trim();
    if (!q) return;
    const res = await fetch(`https://api.themoviedb.org/3/search/multi?api_key=${TMDB_KEY}&query=${encodeURIComponent(q)}`);
    const data = await res.json();
    renderResults(data.results || []);
}

function renderResults(results) {
    const box = document.getElementById('searchResults');
    box.classList.remove('hidden');
    box.innerHTML = '';
    results.slice(0, 8).forEach(item => {
        if (item.media_type === 'person') return;
        const div = document.createElement('div');
        div.className = 'result-item';
        div.innerHTML = `
            <img src="${item.poster_path ? 'https://image.tmdb.org/t/p/w92'+item.poster_path : ''}" onerror="this.style.display='none'">
            <div>
                <strong>${item.title || item.name}</strong>
                <small>${item.media_type === 'tv' ? 'TV Show' : 'Movie'} · ${(item.release_date || item.first_air_date || '').slice(0,4)}</small>
            </div>`;
        div.addEventListener('click', () => loadStream(item));
        box.appendChild(div);
    });
}

async function loadStream(item) {
    document.getElementById('searchResults').classList.add('hidden');
    document.getElementById('syncStatus').textContent = 'Loading stream...';

    // get IMDB id
    const type = item.media_type === 'tv' ? 'tv' : 'movie';
    const extRes = await fetch(`https://api.themoviedb.org/3/${type}/${item.id}/external_ids?api_key=${TMDB_KEY}`);
    const extData = await extRes.json();
    const imdbId = extData.imdb_id;
    if (!imdbId) { document.getElementById('syncStatus').textContent = 'No stream found'; return; }

    // torrentio stream
    // FILL: replace FILL_RD_KEY with your Real-Debrid API key, or remove realdebrid= for no RD
    const streamRes = await fetch(`https://torrentio.strem.fun/realdebrid=FILL_RD_KEY/stream/${type}/${imdbId}.json`);
    const streamData = await streamRes.json();
    const streams = streamData.streams || [];
    if (!streams.length) { document.getElementById('syncStatus').textContent = 'No stream found'; return; }

    const url = streams[0].url;
    const player = document.getElementById('videoPlayer');
    document.getElementById('noStream').classList.add('hidden');
    player.classList.remove('hidden');
    player.src = url;
    player.play();
    document.getElementById('syncStatus').textContent = 'Streaming';

    // sync state to firebase room
    import('./room.js').then(({ syncPlay }) => syncPlay(url, 0));
}

// chat
document.getElementById('chatSendBtn').addEventListener('click', sendChat);
document.getElementById('chatInput').addEventListener('keydown', e => {
    if (e.key === 'Enter') sendChat();
});

function sendChat() {
    const msg = document.getElementById('chatInput').value.trim();
    if (!msg) return;
    document.getElementById('chatInput').value = '';
    import('./room.js').then(({ sendMessage }) => sendMessage(msg));
}

// sync button
document.getElementById('syncBtn').addEventListener('click', () => {
    import('./room.js').then(({ syncToHost }) => syncToHost());
});

export function enterRoomScreen(code) {
    document.getElementById('roomCodeDisplay').textContent = code;
    show('room');
    import('./room.js').then(({ listenRoom }) => listenRoom(code, auth.currentUser));
}
