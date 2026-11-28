
import {
    auth,
    googleProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged
} from './firebase-config.js';

import {
    joinRoom,
    createRoom,
    leaveRoom
} from './room.js';

const get = id => document.getElementById(id);

const screens = {
    auth: get('authScreen'),
    lobby: get('lobbyScreen'),
    room: get('roomScreen')
};

function show(screen) {
    Object.values(screens).forEach(element => {
        if (element) element.classList.add('hidden');
    });

    if (screens[screen]) {
        screens[screen].classList.remove('hidden');
    }
}

function showError(message) {
    console.error(message);
    alert(message);
}

// Authentication

function getAuthErrorMessage(error) {
    switch (error.code) {
        case 'auth/unauthorized-domain':
            return 'This website domain is not authorized in Firebase. Add your domain under Authentication > Settings > Authorized domains.';

        case 'auth/operation-not-allowed':
            return 'Google sign-in is disabled in Firebase. Enable Google under Authentication > Sign-in method.';

        case 'auth/popup-blocked':
            return 'Your browser blocked the Google sign-in popup. Allow popups for this website.';

        case 'auth/popup-closed-by-user':
            return 'The Google sign-in window was closed before login finished.';

        case 'auth/network-request-failed':
            return 'A network error interrupted Google sign-in. Check your connection and browser Shields settings.';

        default:
            return `Google sign-in failed: ${error.message || error.code || 'Unknown error'}`;
    }
}

onAuthStateChanged(auth, user => {
    if (user) {
        const avatar = get('userAvatar');
        const name = get('userName');

        if (avatar) {
            avatar.src = user.photoURL || '';
            avatar.alt = user.displayName || 'Profile picture';
        }

        if (name) {
            name.textContent = user.displayName || user.email || 'User';
        }

        show('lobby');
    } else {
        show('auth');
    }
});

get('googleBtn')?.addEventListener('click', async () => {
    const button = get('googleBtn');

    try {
        if (button) {
            button.disabled = true;
            button.textContent = 'Signing in...';
        }

        await signInWithPopup(auth, googleProvider);

    } catch (error) {
        showError(getAuthErrorMessage(error));

    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = 'Sign in with Google';
        }
    }
});

// Sign out

get('signOutBtn')?.addEventListener('click', async () => {
    try {
        await leaveRoom();
        await signOut(auth);
    } catch (error) {
        showError(`Could not sign out: ${error.message}`);
    }
});

// Create room

get('createRoomBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;

    if (!user) return;

    try {
        const code = Math.random()
            .toString(36)
            .substring(2, 8)
            .toUpperCase();

        await createRoom(code, user);
        enterRoomScreen(code);

    } catch (error) {
        showError(`Could not create room: ${error.message}`);
    }
});

// Join room

get('joinRoomBtn')?.addEventListener('click', async () => {
    const code = get('roomCodeInput')?.value.trim().toUpperCase();

    if (!code || !auth.currentUser) return;

    try {
        const success = await joinRoom(code, auth.currentUser);

        if (success) {
            enterRoomScreen(code);
        } else {
            alert('Room not found.');
        }

    } catch (error) {
        showError(`Could not join room: ${error.message}`);
    }
});

// Copy room code

get('copyCodeBtn')?.addEventListener('click', async () => {
    const code = get('roomCodeDisplay')?.textContent;

    if (!code) return;

    try {
        await navigator.clipboard.writeText(code);
    } catch (error) {
        showError('Could not copy the room code.');
    }
});

// Leave room

get('leaveRoomBtn')?.addEventListener('click', async () => {
    try {
        await leaveRoom();
        show('lobby');
    } catch (error) {
        showError(`Could not leave room: ${error.message}`);
    }
});

// TMDB SEARCH

const TMDB_KEY = '72a4d3f43b6f0c1453951bb8e831d70e';

get('searchBtn')?.addEventListener('click', searchTitles);

get('searchInput')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        searchTitles();
    }
});

async function searchTitles() {
    const input = get('searchInput');
    const box = get('searchResults');

    const query = input?.value.trim();

    if (!query || !box) return;

    box.textContent = 'Searching...';
    box.classList.remove('hidden');

    try {
        const response = await fetch(
            `https://api.themoviedb.org/3/search/multi?api_key=${TMDB_KEY}&query=${encodeURIComponent(query)}`
        );

        if (!response.ok) {
            throw new Error(`TMDB returned HTTP ${response.status}`);
        }

        const data = await response.json();

        renderResults(data.results || []);

    } catch (error) {
        console.error(error);
        box.textContent = 'Search failed. Please try again.';
    }
}

function renderResults(results) {
    const box = get('searchResults');

    if (!box) return;

    box.replaceChildren();
    box.classList.remove('hidden');

    const filtered = results.filter(item =>
        item.media_type === 'movie' ||
        item.media_type === 'tv'
    ).slice(0, 8);

    if (!filtered.length) {
        box.textContent = 'No results found.';
        return;
    }

    filtered.forEach(item => {
        const result = document.createElement('div');
        result.className = 'result-item';

        const image = document.createElement('img');

        if (item.poster_path) {
            image.src =
                `https://image.tmdb.org/t/p/w92${item.poster_path}`;

            image.alt = '';

            image.onerror = () => {
                image.style.display = 'none';
            };
        } else {
            image.style.display = 'none';
        }

        const details = document.createElement('div');

        const title = document.createElement('strong');
        title.textContent = item.title || item.name || 'Untitled';

        const subtitle = document.createElement('small');

        const year = (
            item.release_date ||
            item.first_air_date ||
            ''
        ).slice(0, 4);

        subtitle.textContent =
            `${item.media_type === 'tv' ? 'TV Show' : 'Movie'} · ${year}`;

        details.append(title, subtitle);
        result.append(image, details);

        result.addEventListener('click', () => loadStream(item));

        box.appendChild(result);
    });
}

// PLAYBACK PROVIDER PLACEHOLDER

async function loadStream(item) {
    const status = get('syncStatus');

    get('searchResults')?.classList.add('hidden');

    if (status) {
        status.textContent = 'Preparing playback...';
    }

    const type = item.media_type === 'tv' ? 'tv' : 'movie';

    try {
        const response = await fetch(
            `https://api.themoviedb.org/3/${type}/${item.id}/external_ids?api_key=${TMDB_KEY}`
        );

        if (!response.ok) {
            throw new Error(`TMDB returned HTTP ${response.status}`);
        }

        const data = await response.json();
        const imdbId = data.imdb_id;

        if (!imdbId) {
            if (status) status.textContent = 'IMDb ID not found.';
            return;
        }

        // ==========================================
        // TORRENTIO INTEGRATION PLACEHOLDER
        // ==========================================
        //
        // Selected item: item
        // Media type:    type
        // IMDb ID:       imdbId
        //
        // Add your authorized playback provider here.
        //
        // Expected playback URL variable:
        // const playbackUrl = '';
        //
        // ==========================================

        if (status) {
            status.textContent =
                `Selected: ${item.title || item.name} (${imdbId}). Playback provider not configured.`;
        }

    } catch (error) {
        console.error(error);

        if (status) {
            status.textContent = 'Could not prepare playback.';
        }
    }
}

// CHAT

get('chatSendBtn')?.addEventListener('click', sendChat);

get('chatInput')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
        sendChat();
    }
});

async function sendChat() {
    const input = get('chatInput');
    const message = input?.value.trim();

    if (!message) return;

    input.value = '';

    try {
        const { sendMessage } = await import('./room.js');
        await sendMessage(message);
    } catch (error) {
        showError(`Could not send message: ${error.message}`);
    }
}

// PLAYER SYNCHRONIZATION

get('syncBtn')?.addEventListener('click', async () => {
    try {
        const { syncToHost } = await import('./room.js');
        await syncToHost();
    } catch (error) {
        showError(`Could not synchronize player: ${error.message}`);
    }
});

// ENTER ROOM

export function enterRoomScreen(code) {
    const display = get('roomCodeDisplay');

    if (display) {
        display.textContent = code;
    }

    show('room');

    import('./room.js')
        .then(({ listenRoom, enablePlayerSync }) => {
            listenRoom(code, auth.currentUser);
            enablePlayerSync();
        })
        .catch(error => {
            showError(`Could not load room: ${error.message}`);
        });
}
