
import {
    db,
    ref,
    set,
    get,
    onValue,
    update,
    push,
    remove,
    runTransaction
} from './firebase-config.js';

// STATE

let currentRoom = null;
let currentUser = null;
let currentProfile = {};

let unsubscribers = [];
let playerSyncHandlers = [];
let suppressSyncUntil = 0;

// HELPERS

function stopRoomListeners() {
    unsubscribers.forEach(unsubscribe => unsubscribe());
    unsubscribers = [];
}

function stopPlayerSync() {
    const player = document.getElementById('videoPlayer');

    if (!player) return;

    playerSyncHandlers.forEach(([event, handler]) => {
        player.removeEventListener(event, handler);
    });

    playerSyncHandlers = [];
}

function suppressRemoteEvents() {
    suppressSyncUntil = Date.now() + 1200;
}

function shouldIgnoreSync() {
    return Date.now() < suppressSyncUntil;
}

function updateStream(data) {
    if (!currentRoom) return Promise.resolve();

    return update(ref(db, `rooms/${currentRoom}/stream`), {
        ...data,
        updatedAt: Date.now()
    });
}

async function getUserProfile(user) {
    const snapshot = await get(ref(db, `users/${user.uid}`));
    const saved = snapshot.val() || {};

    return {
        name: saved.name || user.displayName || 'Guest',
        username: saved.username || '',
        avatar: saved.avatar || user.photoURL || ''
    };
}

// CREATE ROOM

export async function createRoom(code, user) {
    currentRoom = code;
    currentUser = user;
    currentProfile = await getUserProfile(user);

    await set(ref(db, `rooms/${code}`), {
        host: user.uid,
        createdAt: Date.now(),

        stream: {
            url: '',
            time: 0,
            playing: false
        }
    });

    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        ...currentProfile
    });
}

// JOIN ROOM

export async function joinRoom(code, user) {
    const snapshot = await get(ref(db, `rooms/${code}`));

    if (!snapshot.exists()) {
        return false;
    }

    currentRoom = code;
    currentUser = user;
    currentProfile = await getUserProfile(user);

    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        ...currentProfile
    });

    return true;
}

// UPDATE PROFILE IN CURRENT ROOM

export async function updateMemberProfile(profile) {
    currentProfile = {
        ...currentProfile,
        ...profile
    };

    if (!currentRoom || !currentUser) return;

    await update(
        ref(db, `rooms/${currentRoom}/members/${currentUser.uid}`),
        currentProfile
    );
}

// LEAVE ROOM

export async function leaveRoom() {
    if (!currentRoom || !currentUser) return;

    const room = currentRoom;
    const user = currentUser;

    try {
        const membersRef = ref(db, `rooms/${room}/members`);

        const result = await runTransaction(membersRef, members => {
            if (!members) return null;

            delete members[user.uid];

            return Object.keys(members).length > 0
                ? members
                : null;
        });

        if (!result.snapshot.exists()) {
            await remove(ref(db, `rooms/${room}`));
        }

    } finally {
        stopRoomListeners();
        stopPlayerSync();

        currentRoom = null;
        currentUser = null;
        currentProfile = {};
        suppressSyncUntil = 0;

        const player = document.getElementById('videoPlayer');

        if (player) {
            player.pause();
            player.removeAttribute('src');
            player.load();
            player.style.display = 'none';
        }

        document.getElementById('noStream')
            ?.classList.remove('hidden');
    }
}

// LISTEN TO ROOM

export function listenRoom(code, user) {
    stopRoomListeners();

    currentRoom = code;
    currentUser = user;

    // MEMBERS

    const membersRef = ref(db, `rooms/${code}/members`);

    const u1 = onValue(membersRef, snapshot => {
        const members = snapshot.val() || {};
        const list = document.getElementById('membersList');

        if (!list) return;

        list.replaceChildren();

        Object.values(members).forEach(member => {
            const li = document.createElement('li');

            li.style.display = 'flex';
            li.style.alignItems = 'center';
            li.style.gap = '10px';

            if (member.avatar) {
                const img = document.createElement('img');

                img.src = member.avatar;
                img.alt = '';
                img.width = 32;
                img.height = 32;

                img.style.width = '32px';
                img.style.height = '32px';
                img.style.minWidth = '32px';
                img.style.minHeight = '32px';
                img.style.maxWidth = '32px';
                img.style.maxHeight = '32px';
                img.style.objectFit = 'cover';
                img.style.borderRadius = '50%';
                img.style.flexShrink = '0';

                img.onerror = () => img.remove();

                li.appendChild(img);
            }

            const name = document.createElement('span');

            name.textContent = member.username
                ? `@${member.username}`
                : member.name || 'Guest';

            li.appendChild(name);
            list.appendChild(li);
        });
    });

    unsubscribers.push(u1);

    // CHAT

    const chatRef = ref(db, `rooms/${code}/chat`);

    const u2 = onValue(chatRef, snapshot => {
        const messages = snapshot.val() || {};
        const box = document.getElementById('chatMessages');

        if (!box) return;

        box.replaceChildren();

        const sortedMessages = Object.values(messages)
            .sort((a, b) => (a.at || 0) - (b.at || 0));

        sortedMessages.forEach(message => {
            const div = document.createElement('div');
            div.className = 'chat-msg';

            const name = document.createElement('strong');

            name.textContent = (message.username
                ? `@${message.username}`
                : message.name || 'Guest') + ':';

            const text = document.createTextNode(
                ' ' + (message.text || '')
            );

            div.append(name, text);
            box.appendChild(div);
        });

        box.scrollTop = box.scrollHeight;
    });

    unsubscribers.push(u2);

    // VIDEO STREAM

    const streamRef = ref(db, `rooms/${code}/stream`);

    const u3 = onValue(streamRef, snapshot => {
        const stream = snapshot.val();

        if (!stream || !stream.url) return;

        const player = document.getElementById('videoPlayer');
        const noStream = document.getElementById('noStream');

        if (!player) return;

        const isNewVideo =
            player.getAttribute('src') !== stream.url;

        suppressRemoteEvents();

        if (isNewVideo) {
            player.src = stream.url;
            player.load();
        }

        player.style.display = 'block';
        noStream?.classList.add('hidden');

        const targetTime = stream.time || 0;
        const difference = Math.abs(player.currentTime - targetTime);

        if (difference > 2) {
            player.currentTime = targetTime;
        }

        if (stream.playing) {
            if (player.paused) {
                player.play().catch(error => {
                    console.warn('Playback requires user interaction:', error);
                });
            }
        } else if (!player.paused) {
            player.pause();
        }
    });

    unsubscribers.push(u3);
}

// ENABLE VIDEO SYNCHRONIZATION

export function enablePlayerSync() {
    const player = document.getElementById('videoPlayer');

    if (!player) return;

    stopPlayerSync();

    const onPlay = () => {
        if (!currentRoom || shouldIgnoreSync()) return;

        updateStream({
            playing: true,
            time: player.currentTime
        }).catch(console.error);
    };

    const onPause = () => {
        if (!currentRoom || shouldIgnoreSync()) return;

        updateStream({
            playing: false,
            time: player.currentTime
        }).catch(console.error);
    };

    const onSeeked = () => {
        if (!currentRoom || shouldIgnoreSync()) return;

        updateStream({
            time: player.currentTime
        }).catch(console.error);
    };

    player.addEventListener('play', onPlay);
    player.addEventListener('pause', onPause);
    player.addEventListener('seeked', onSeeked);

    playerSyncHandlers = [
        ['play', onPlay],
        ['pause', onPause],
        ['seeked', onSeeked]
    ];
}

// CHANGE STREAM

export async function syncPlay(url, time = 0) {
    if (!currentRoom) return;

    suppressRemoteEvents();

    await updateStream({
        url,
        time,
        playing: true
    });
}

// SYNC TO HOST

export async function syncToHost() {
    if (!currentRoom) return;

    const snapshot = await get(
        ref(db, `rooms/${currentRoom}/stream`)
    );

    const stream = snapshot.val();

    if (!stream || !stream.url) return;

    const player = document.getElementById('videoPlayer');

    if (!player) return;

    suppressRemoteEvents();

    if (player.getAttribute('src') !== stream.url) {
        player.src = stream.url;
        player.load();
    }

    player.style.display = 'block';

    document.getElementById('noStream')
        ?.classList.add('hidden');

    player.currentTime = stream.time || 0;

    if (stream.playing) {
        player.play().catch(error => {
            console.warn('Playback requires user interaction:', error);
        });
    } else {
        player.pause();
    }
}

// SEND CHAT MESSAGE

export async function sendMessage(text) {
    if (!currentRoom || !currentUser) return;

    const message = text.trim();

    if (!message) return;

    await push(ref(db, `rooms/${currentRoom}/chat`), {
        name: currentProfile.name || currentUser.displayName || 'Guest',
        username: currentProfile.username || '',
        text: message,
        at: Date.now()
    });
}
