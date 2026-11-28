
import {
    auth,
    db,
    googleProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
    updateProfile,
    ref,
    get as getData,
    set as setData,
    update as updateData,
    remove,
    runTransaction
} from './firebase-config.js';

import {
    joinRoom,
    createRoom,
    leaveRoom,
    updateMemberProfile
} from './room.js';

const get = id => document.getElementById(id);

const screens = {
    auth: get('authScreen'),
    lobby: get('lobbyScreen'),
    room: get('roomScreen')
};

let savedProfile = null;
let selectedAvatar = '';
let currentItem = null;
let currentSeason = 1;
let currentEpisode = 1;

function show(screen) {
    Object.values(screens).forEach(element => {
        if (element) element.classList.add('hidden');
    });

    screens[screen]?.classList.remove('hidden');
}

function showError(message) {
    console.error(message);
    alert(message);
}

function fallbackAvatar() {
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="100%" height="100%" fill="#493426"/><circle cx="48" cy="36" r="18" fill="#b19b88"/><path d="M14 96c2-24 15-36 34-36s32 12 34 36" fill="#b19b88"/></svg>'
    );
}

// PROFILE LOADING

async function loadProfile(user) {
    const snapshot = await getData(ref(db, `users/${user.uid}`));
    const stored = snapshot.exists() ? snapshot.val() : {};

    return {
        name: stored.name || user.displayName || user.email?.split('@')[0] || 'User',
        username: stored.username || '',
        avatar: stored.avatar || user.photoURL || ''
    };
}

function updateUserDisplay(profile) {
    const avatar = get('userAvatar');
    const name = get('userName');

    if (avatar) {
        avatar.src = profile.avatar || fallbackAvatar();
        avatar.alt = profile.name || 'Profile picture';
        avatar.onerror = () => {
            avatar.src = fallbackAvatar();
        };
    }

    if (name) {
        name.textContent = profile.name || 'User';
    }
}

// AUTHENTICATION ERRORS

function getAuthErrorMessage(error) {
    switch (error.code) {
        case 'auth/unauthorized-domain':
            return 'This domain is not authorized in Firebase. Add it under Authentication > Settings > Authorized domains.';
        case 'auth/operation-not-allowed':
            return 'Google sign-in is disabled. Enable it under Authentication > Sign-in method.';
        case 'auth/popup-blocked':
            return 'Popup blocked. Allow popups for this site.';
        case 'auth/popup-closed-by-user':
            return 'Sign-in popup closed before completing.';
        case 'auth/network-request-failed':
            return 'Network error during sign-in. Check your connection.';
        default:
            return `Sign-in failed: ${error.message || error.code || 'Unknown error'}`;
    }
}

// USERNAME AVAILABILITY

async function isUsernameAvailable(username, currentUid) {
    const snapshot = await getData(ref(db, `usernames/${username}`));

    if (!snapshot.exists()) {
        return true;
    }

    return snapshot.val() === currentUid;
}

// Atomically claims a username.
// A username already owned by another user cannot be claimed.
async function reserveUsername(username, uid) {
    const result = await runTransaction(
        ref(db, `usernames/${username}`),
        current => {
            if (current === null || current === uid) {
                return uid;
            }

            return;
        }
    );

    if (!result.committed || result.snapshot.val() !== uid) {
        throw new Error(`@${username} is already taken.`);
    }
}

// Remove an old username only if it still belongs to this user.
async function releaseOldUsername(username, uid) {
    if (!username) return;

    const usernameRef = ref(db, `usernames/${username}`);
    const snapshot = await getData(usernameRef);

    if (snapshot.exists() && snapshot.val() === uid) {
        await remove(usernameRef);
    }
}

// AUTHENTICATION

onAuthStateChanged(auth, async user => {
    if (!user) {
        savedProfile = null;
        selectedAvatar = '';
        show('auth');
        return;
    }

    try {
        savedProfile = await loadProfile(user);
        updateUserDisplay(savedProfile);
    } catch (error) {
        console.error('Could not load profile:', error);

        savedProfile = {
            name: user.displayName || user.email || 'User',
            username: '',
            avatar: user.photoURL || ''
        };

        updateUserDisplay(savedProfile);
    }

    show('lobby');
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

get('signOutBtn')?.addEventListener('click', async () => {
    try {
        await leaveRoom();
        await signOut(auth);
    } catch (error) {
        showError(`Could not sign out: ${error.message}`);
    }
});

// PROFILE SETTINGS

function setProfileStatus(message, isError = false) {
    const status = get('profileSettingsStatus');

    if (!status) return;

    status.textContent = message;
    status.style.color = isError ? '#e28b7e' : '#b19b88';
}

function openProfileSettings() {
    const user = auth.currentUser;

    if (!user) return;

    const profile = savedProfile || {};

    const nameInput = get('profileNameInput');
    const usernameInput = get('profileUsernameInput');
    const preview = get('profileAvatarPreview');
    const modal = get('profileSettingsModal');
    const fileName = get('profileAvatarFileName');
    const fileInput = get('profileAvatarFileInput');

    if (!nameInput || !usernameInput || !preview || !modal) {
        console.error('Profile settings HTML elements are missing.');
        setProfileStatus('Profile settings could not be opened.', true);
        return;
    }

    nameInput.value = profile.name || user.displayName || '';
    usernameInput.value = profile.username || '';

    selectedAvatar = profile.avatar || user.photoURL || '';

    preview.src = selectedAvatar || fallbackAvatar();

    preview.onerror = () => {
        preview.src = fallbackAvatar();
    };

    if (fileName) {
        fileName.textContent = 'No file selected';
    }

    if (fileInput) {
        fileInput.value = '';
    }

    setProfileStatus('');
    modal.classList.remove('hidden');
}

get('profileSettingsBtn')?.addEventListener('click', openProfileSettings);

// AVATAR FILE PICKER

get('profileAvatarFileBtn')?.addEventListener('click', () => {
    get('profileAvatarFileInput')?.click();
});

get('profileAvatarFileInput')?.addEventListener('change', event => {
    const file = event.target.files?.[0];

    if (!file) return;

    if (!file.type.startsWith('image/')) {
        setProfileStatus('Please select an image file.', true);
        event.target.value = '';
        return;
    }

    if (file.size > 2 * 1024 * 1024) {
        setProfileStatus('Image must be under 2MB.', true);
        event.target.value = '';
        return;
    }

    const reader = new FileReader();

    reader.onload = event => {
        selectedAvatar = event.target.result;

        const preview = get('profileAvatarPreview');

        if (preview) {
            preview.src = selectedAvatar;
        }

        const fileName = get('profileAvatarFileName');

        if (fileName) {
            fileName.textContent = file.name;
        }

        setProfileStatus('Profile picture selected.');
    };

    reader.onerror = () => {
        setProfileStatus('Could not read the selected image.', true);
    };

    reader.readAsDataURL(file);
});

// USERNAME AVAILABILITY CHECK

let usernameCheckTimer = null;

get('profileUsernameInput')?.addEventListener('input', event => {
    const username = event.target.value.trim().toLowerCase();

    clearTimeout(usernameCheckTimer);

    if (!username || !/^[a-z0-9_]{3,20}$/.test(username)) {
        setProfileStatus('');
        return;
    }

    setProfileStatus('Checking username...');

    usernameCheckTimer = setTimeout(async () => {
        try {
            const available = await isUsernameAvailable(
                username,
                auth.currentUser?.uid
            );

            // Ignore outdated checks if the input changed.
            if (
                get('profileUsernameInput')?.value.trim().toLowerCase()
                !== username
            ) {
                return;
            }

            setProfileStatus(
                available
                    ? `@${username} is available.`
                    : `@${username} is already taken.`,
                !available
            );
        } catch (error) {
            console.error('Username check failed:', error);
            setProfileStatus('Could not check username availability.', true);
        }
    }, 500);
});

// SAVE PROFILE

get('saveProfileBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;

    if (!user) {
        setProfileStatus('You must be signed in.', true);
        return;
    }

    const button = get('saveProfileBtn');
    const nameInput = get('profileNameInput');
    const usernameInput = get('profileUsernameInput');

    if (!button || !nameInput || !usernameInput) {
        setProfileStatus('Profile settings elements are missing.', true);
        return;
    }

    const name = nameInput.value.trim();
    const username = usernameInput.value.trim().toLowerCase();
    const avatar = selectedAvatar || '';

    if (!name || name.length > 30) {
        setProfileStatus(
            'Display name must be between 1 and 30 characters.',
            true
        );
        return;
    }

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        setProfileStatus(
            'Username must be 3–20 characters using lowercase letters, numbers, or underscores.',
            true
        );
        return;
    }

    if (
        avatar &&
        !avatar.startsWith('data:image/') &&
        !avatar.startsWith('http://') &&
        !avatar.startsWith('https://')
    ) {
        setProfileStatus('Invalid profile picture.', true);
        return;
    }

    if (avatar && !avatar.startsWith('data:')) {
        try {
            const parsed = new URL(avatar);

            if (!['http:', 'https:'].includes(parsed.protocol)) {
                throw new Error('Invalid protocol');
            }
        } catch {
            setProfileStatus('Enter a valid image URL.', true);
            return;
        }
    }

    button.disabled = true;
    button.textContent = 'Saving...';

    const oldUsername = savedProfile?.username || '';
    const profile = {
        name,
        username,
        avatar
    };

    let usernameClaimed = false;

    try {
        setProfileStatus('Checking username...');

        // Reserve the username using an atomic transaction.
        await reserveUsername(username, user.uid);
        usernameClaimed = true;

        setProfileStatus('Saving profile...');

        // Update the user record without deleting other existing fields.
        try {
            await updateData(ref(db, `users/${user.uid}`), profile);
        } catch (error) {
            // Release a newly claimed username if saving the profile failed.
            if (username !== oldUsername) {
                try {
                    await releaseOldUsername(username, user.uid);
                } catch (cleanupError) {
                    console.error('Username cleanup failed:', cleanupError);
                }
            }

            throw error;
        }

        // Update Firebase Authentication profile.
        try {
            await updateProfile(user, {
                displayName: name,
                photoURL: avatar && !avatar.startsWith('data:')
                    ? avatar
                    : null
            });
        } catch (error) {
            // The Realtime Database profile has already been saved.
            console.warn('Firebase Auth profile update failed:', error);
        }

        // Release the previous username after the new profile is saved.
        if (oldUsername && oldUsername !== username) {
            try {
                await releaseOldUsername(oldUsername, user.uid);
            } catch (error) {
                console.error('Could not release old username:', error);
            }
        }

        savedProfile = profile;
        updateUserDisplay(profile);

        // Update the user's room profile if they are currently in a room.
        try {
            await updateMemberProfile(profile);
        } catch (error) {
            console.warn('Could not update room profile:', error);
        }

        setProfileStatus('Profile saved successfully.');

        get('profileSettingsModal')?.classList.add('hidden');

    } catch (error) {
        console.error('Profile save failed:', error);

        setProfileStatus(
            `Could not save profile: ${error.message || 'Unknown error'}`,
            true
        );
    } finally {
        button.disabled = false;
        button.textContent = 'Save changes';
    }
});

// CREATE ROOM

get('createRoomBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;

    if (!user) return;

    try {
        const code = Math.random().toString(36).substring(2, 8).toUpperCase();

        await createRoom(code, user);
        enterRoomScreen(code);
    } catch (error) {
        showError(`Could not create room: ${error.message}`);
    }
});

// JOIN ROOM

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

// COPY ROOM CODE

get('copyCodeBtn')?.addEventListener('click', async () => {
    const code = get('roomCodeDisplay')?.textContent;

    if (!code) return;

    try {
        await navigator.clipboard.writeText(code);
    } catch {
        showError('Could not copy the room code.');
    }
});

// LEAVE ROOM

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
    if (event.key === 'Enter') searchTitles();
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
        item.media_type === 'movie' || item.media_type === 'tv'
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
            image.src = `https://image.tmdb.org/t/p/w92${item.poster_path}`;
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
        const year = (item.release_date || item.first_air_date || '').slice(0, 4);

        subtitle.textContent = `${item.media_type === 'tv' ? 'TV Show' : 'Movie'} · ${year}`;

        details.append(title, subtitle);
        result.append(image, details);

        result.addEventListener('click', () => loadStream(item));

        box.appendChild(result);
    });
}

// STREAM

async function loadStream(item, season = 1, episode = 1) {
    const status = get('syncStatus');
    const player = get('videoPlayer');
    const episodeControls = get('episodeControls');

    get('searchResults')?.classList.add('hidden');

    if (status) {
        status.textContent = 'Loading...';
    }

    currentItem = item;
    currentSeason = season;
    currentEpisode = episode;

    const type = item.media_type === 'tv' ? 'tv' : 'movie';

    try {
        const response = await fetch(
            `https://api.themoviedb.org/3/${type}/${item.id}/external_ids?api_key=${TMDB_KEY}`
        );

        if (!response.ok) {
            throw new Error(`TMDB ${response.status}`);
        }

        const data = await response.json();
        const imdbId = data.imdb_id;

        if (!imdbId) {
            if (status) status.textContent = 'IMDb ID not found.';
            return;
        }

        const torrentioBase = 'https://torrentio.strem.fun/stream';

        const torrentioPath = type === 'tv'
            ? `${torrentioBase}/series/${imdbId}:${season}:${episode}.json`
            : `${torrentioBase}/movie/${imdbId}.json`;

        let streamUrl = null;

        try {
            const tRes = await fetch(torrentioPath);

            if (tRes.ok) {
                const tData = await tRes.json();
                const streams = tData.streams || [];
                const best = streams.find(s => s.url);

                if (best) {
                    streamUrl = best.url;
                }
            }
        } catch (error) {
            console.warn('Torrentio fetch failed, falling back:', error);
        }

        if (!streamUrl) {
            streamUrl = type === 'tv'
                ? `https://vidsrc.to/embed/tv/${imdbId}/${season}/${episode}`
                : `https://vidsrc.to/embed/movie/${imdbId}`;
        }

        if (player) {
            player.src = streamUrl;
            player.classList.remove('hidden');
        }

        if (episodeControls && type === 'tv') {
            episodeControls.classList.remove('hidden');

            const sNum = get('seasonNum');
            const eNum = get('episodeNum');

            if (sNum) sNum.textContent = season;
            if (eNum) eNum.textContent = episode;
        } else if (episodeControls) {
            episodeControls.classList.add('hidden');
        }

        if (status) {
            status.textContent = `Playing: ${item.title || item.name}${type === 'tv' ? ` S${season}E${episode}` : ''}`;
        }

    } catch (error) {
        console.error(error);

        if (status) {
            status.textContent = 'Could not load stream.';
        }
    }
}

// EPISODE CONTROLS

get('prevEpBtn')?.addEventListener('click', () => {
    if (!currentItem) return;

    if (currentEpisode > 1) {
        currentEpisode--;
    } else if (currentSeason > 1) {
        currentSeason--;
        currentEpisode = 1;
    }

    loadStream(currentItem, currentSeason, currentEpisode);
});

get('nextEpBtn')?.addEventListener('click', () => {
    if (!currentItem) return;

    currentEpisode++;
    loadStream(currentItem, currentSeason, currentEpisode);
});

get('prevSeasonBtn')?.addEventListener('click', () => {
    if (!currentItem || currentSeason <= 1) return;

    currentSeason--;
    currentEpisode = 1;

    loadStream(currentItem, currentSeason, currentEpisode);
});

get('nextSeasonBtn')?.addEventListener('click', () => {
    if (!currentItem) return;

    currentSeason++;
    currentEpisode = 1;

    loadStream(currentItem, currentSeason, currentEpisode);
});

// CHAT

get('chatSendBtn')?.addEventListener('click', sendChat);

get('chatInput')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') sendChat();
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
