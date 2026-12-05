import {
    db,
    ref,
    set,
    get as getData,
    onValue,
    update,
    push,
    remove
} from './firebase-config.js';

let currentRoom = null;
let currentUser = null;
let currentProfile = null;
let unsubscribers = [];
let playerSyncHandlers = [];
let suppressSyncUntil = 0;

const get = id => document.getElementById(id);

function fallbackAvatar() {
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="100%" height="100%" fill="#493426"/><circle cx="48" cy="36" r="18" fill="#b19b88"/><path d="M14 96c2-24 15-36 34-36s32 12 34 36" fill="#b19b88"/></svg>'
    );
}

async function getUserProfile(user) {
    const snapshot = await getData(ref(db, `users/${user.uid}`));
    const stored = snapshot.exists() ? snapshot.val() : {};
    return {
        name: stored.name || user.displayName || user.email?.split('@')[0] || 'User',
        username: stored.username || '',
        avatar: stored.avatar || user.photoURL || ''
    };
}

function stopListeners() {
    unsubscribers.forEach(unsubscribe => unsubscribe());
    unsubscribers = [];
}

function stopPlayerSync() {
    const video = get('videoPlayer');
    if (video) {
        playerSyncHandlers.forEach(({ event, handler }) => {
            video.removeEventListener(event, handler);
        });
    }
    playerSyncHandlers = [];
}

async function addSystemMessage(text) {
    if (!currentRoom) return;
    await push(ref(db, `rooms/${currentRoom}/messages`), {
        type: 'system',
        text,
        timestamp: Date.now()
    });
}

export async function createRoom(code, user) {
    currentUser = user;
    currentProfile = await getUserProfile(user);
    currentRoom = code;
    const roomData = {
        host: user.uid,
        createdAt: Date.now(),
        members: {
            [user.uid]: {
                uid: user.uid,
                ...currentProfile,
                joinedAt: Date.now()
            }
        },
        messages: {}
    };
    await set(ref(db, `rooms/${code}`), roomData);
    await addSystemMessage(`${currentProfile.name || 'Someone'} created the room and joined.`);
    return code;
}

export async function joinRoom(code, user) {
    const snapshot = await getData(ref(db, `rooms/${code}`));
    if (!snapshot.exists()) return false;
    currentUser = user;
    currentProfile = await getUserProfile(user);
    currentRoom = code;
    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        uid: user.uid,
        ...currentProfile,
        joinedAt: Date.now()
    });
    await addSystemMessage(`${currentProfile.name || 'Someone'} joined the room.`);
    return true;
}

export async function leaveRoom() {
    stopListeners();
    stopPlayerSync();
    if (currentRoom && currentUser) {
        const room = currentRoom;
        const user = currentUser;
        const profile = currentProfile;
        try {
            await addSystemMessage(`${profile?.name || 'Someone'} left the room.`);
        } catch (error) {
            console.warn('Could not send leave notification:', error);
        }
        await remove(ref(db, `rooms/${room}/members/${user.uid}`));
        // delete room if empty
        try {
            const membersSnap = await getData(ref(db, `rooms/${room}/members`));
            if (!membersSnap.exists() || Object.keys(membersSnap.val() || {}).length === 0) {
                await remove(ref(db, `rooms/${room}`));
            }
        } catch (error) {
            console.warn('Could not clean up empty room:', error);
        }
    }
    currentRoom = null;
    currentUser = null;
    currentProfile = null;
}

export async function updateMemberProfile(profile) {
    if (!currentRoom || !currentUser) return;
    currentProfile = { ...profile };
    await update(ref(db, `rooms/${currentRoom}/members/${currentUser.uid}`), {
        name: profile.name,
        username: profile.username,
        avatar: profile.avatar || ''
    });
}

function renderMembers(members) {
    const box = get('membersList');
    if (!box) return;
    box.replaceChildren();
    const entries = Object.values(members || {});
    if (!entries.length) {
        const empty = document.createElement('span');
        empty.className = 'muted';
        empty.textContent = 'No members yet.';
        box.appendChild(empty);
        return;
    }
    entries.forEach(member => {
        const row = document.createElement('div');
        row.className = 'member-item';
        const image = document.createElement('img');
        image.src = member.avatar || fallbackAvatar();
        image.alt = '';
        image.onerror = () => { image.src = fallbackAvatar(); };
        const details = document.createElement('div');
        details.className = 'member-details';
        const name = document.createElement('strong');
        name.textContent = member.name || 'User';
        const username = document.createElement('small');
        username.textContent = member.username ? `@${member.username}` : 'Member';
        details.append(name, username);
        row.append(image, details);
        box.appendChild(row);
    });
}

function renderMessages(messages) {
    const box = get('chatMessages');
    if (!box) return;
    box.replaceChildren();
    const entries = Object.entries(messages || {})
        .sort((a, b) => (a[1].timestamp || 0) - (b[1].timestamp || 0))
        .slice(-100);
    entries.forEach(([, message]) => {
        if (message.type === 'system') {
            const systemRow = document.createElement('div');
            systemRow.className = 'chat-system-message';
            systemRow.textContent = message.text || '';
            box.appendChild(systemRow);
            return;
        }
        const row = document.createElement('div');
        row.className = 'chat-message';
        const image = document.createElement('img');
        image.className = 'chat-avatar';
        image.src = message.avatar || fallbackAvatar();
        image.alt = '';
        image.onerror = () => { image.src = fallbackAvatar(); };
        const content = document.createElement('div');
        content.className = 'chat-message-content';
        const header = document.createElement('div');
        header.className = 'chat-message-header';
        const author = document.createElement('strong');
        author.textContent = message.username ? `@${message.username}` : (message.name || 'User');
        const time = document.createElement('small');
        time.textContent = message.timestamp
            ? new Date(message.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '';
        const text = document.createElement('span');
        text.className = 'chat-message-text';
        text.textContent = message.text || '';
        header.append(author, time);
        content.append(header, text);
        row.append(image, content);
        box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
}

export function listenRoom(code, user) {
    stopListeners();
    currentRoom = code;
    currentUser = user;

    unsubscribers.push(
        onValue(ref(db, `rooms/${code}/members`), snapshot => {
            renderMembers(snapshot.val() || {});
        })
    );

    unsubscribers.push(
        onValue(ref(db, `rooms/${code}/messages`), snapshot => {
            renderMessages(snapshot.val() || {});
        })
    );

    // stream sync — iframe + video, handles late joiners
    unsubscribers.push(
        onValue(ref(db, `rooms/${code}/stream`), snapshot => {
            const stream = snapshot.val();
            if (!stream || !stream.url) return;

            const player = get('videoPlayer');
            const iframe = get('embeddedPlayer');
            const noStream = get('noStream');
            const status = get('syncStatus');

            if (stream.type === 'embed') {
                if (!iframe) return;
                const startedAt = stream.startedAt || Date.now();
                const offsetSeconds = Math.floor((Date.now() - startedAt) / 1000);
                let src = stream.url;
                if (offsetSeconds > 5) {
                    src = src.includes('?')
                        ? `${src}&t=${offsetSeconds}`
                        : `${src}?t=${offsetSeconds}`;
                }
                if (iframe.src !== src) {
                    iframe.src = src;
                    iframe.classList.remove('hidden');
                    if (player) player.classList.add('hidden');
                    if (noStream) noStream.classList.add('hidden');
                    if (status) status.textContent = 'Player loaded';
                }
            } else if (stream.type === 'video') {
                if (!player) return;
                if (player.src !== stream.url) {
                    player.src = stream.url;
                    player.classList.remove('hidden');
                    if (iframe) { iframe.src = 'about:blank'; iframe.classList.add('hidden'); }
                    if (noStream) noStream.classList.add('hidden');
                }
                const diff = Math.abs(player.currentTime - (stream.currentTime || 0));
                suppressSyncUntil = Date.now() + 500;
                if (diff > 2) player.currentTime = stream.currentTime || 0;
                if (!stream.paused && player.paused) player.play().catch(() => {});
                if (stream.paused && !player.paused) player.pause();
                if (status) status.textContent = 'Streaming';
            }
        })
    );

    // countdown sync
    unsubscribers.push(
        onValue(ref(db, `rooms/${code}/countdown`), snapshot => {
            const data = snapshot.val();
            if (!data || !data.startAt) return;
            const msUntil = data.startAt - Date.now();
            const status = get('syncStatus');
            const countdownDisplay = get('countdownDisplay');

            if (msUntil <= 0) {
                if (countdownDisplay) countdownDisplay.classList.add('hidden');
                return;
            }

            if (countdownDisplay) countdownDisplay.classList.remove('hidden');

            const interval = setInterval(() => {
                const remaining = Math.ceil((data.startAt - Date.now()) / 1000);
                if (remaining <= 0) {
                    clearInterval(interval);
                    if (countdownDisplay) {
                        countdownDisplay.textContent = 'Go!';
                        setTimeout(() => countdownDisplay.classList.add('hidden'), 1000);
                    }
                    if (status) status.textContent = 'Started — enjoy!';
                    return;
                }
                if (countdownDisplay) countdownDisplay.textContent = `Starting in ${remaining}...`;
                if (status) status.textContent = `Starting in ${remaining}...`;
            }, 250);
        })
    );
}

export async function sendMessage(message) {
    if (!currentRoom || !currentUser) throw new Error('You are not currently in a room.');
    if (!currentProfile) currentProfile = await getUserProfile(currentUser);
    await push(ref(db, `rooms/${currentRoom}/messages`), {
        uid: currentUser.uid,
        name: currentProfile.name || 'User',
        username: currentProfile.username || '',
        avatar: currentProfile.avatar || '',
        text: message.slice(0, 500),
        timestamp: Date.now()
    });
}

export function enablePlayerSync() {
    stopPlayerSync();
    const video = get('videoPlayer');
    if (!video || !currentRoom || !currentUser) return;

    const publishState = async () => {
        if (Date.now() < suppressSyncUntil || !currentRoom) return;
        try {
            await update(ref(db, `rooms/${currentRoom}/stream`), {
                currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
                paused: video.paused,
                updatedAt: Date.now(),
                updatedBy: currentUser.uid
            });
        } catch (error) {
            console.error('Could not sync player state:', error);
        }
    };

    ['play', 'pause', 'seeked'].forEach(event => {
        video.addEventListener(event, publishState);
        playerSyncHandlers.push({ event, handler: publishState });
    });
}

export async function syncPlay(url, time, type = 'embed') {
    if (!currentRoom) return;
    await update(ref(db, `rooms/${currentRoom}/stream`), {
        url,
        type,
        currentTime: time || 0,
        paused: false,
        startedAt: Date.now(),
        updatedAt: Date.now(),
        updatedBy: currentUser?.uid || ''
    });
}

export async function startTogether() {
    if (!currentRoom) return;
    const startAt = Date.now() + 5000;
    await update(ref(db, `rooms/${currentRoom}/countdown`), {
        startAt,
        triggeredBy: currentUser?.uid || ''
    });
}

export async function syncToHost() {
    if (!currentRoom) throw new Error('You are not currently in a room.');
    const snapshot = await getData(ref(db, `rooms/${currentRoom}/stream`));
    if (!snapshot.exists()) {
        const status = get('syncStatus');
        if (status) status.textContent = 'No host playback state is available yet.';
        return;
    }
    const state = snapshot.val();
    const video = get('videoPlayer');
    const iframe = get('embeddedPlayer');
    const status = get('syncStatus');

    if (state.type === 'embed' && iframe) {
        const startedAt = state.startedAt || Date.now();
        const offsetSeconds = Math.floor((Date.now() - startedAt) / 1000);
        let src = state.url;
        if (offsetSeconds > 5) {
            src = src.includes('?')
                ? `${src}&t=${offsetSeconds}`
                : `${src}?t=${offsetSeconds}`;
        }
        if (iframe.src !== src) {
            iframe.src = src;
            iframe.classList.remove('hidden');
            if (video) video.classList.add('hidden');
        }
        if (status) status.textContent = 'Synced to host.';
        return;
    }

    if (!video) return;
    suppressSyncUntil = Date.now() + 1500;
    if (typeof state.currentTime === 'number' && Number.isFinite(state.currentTime)) {
        try { video.currentTime = state.currentTime; } catch (e) { console.warn(e); }
    }
    if (state.paused === false) {
        try { await video.play(); } catch (e) { console.warn(e); }
    } else {
        video.pause();
    }
    if (status) status.textContent = 'Player synchronized.';
}