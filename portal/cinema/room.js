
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

// CREATE ROOM

export async function createRoom(code, user) {
    currentRoom = code;
    currentUser = user;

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
        name: user.displayName || 'Guest',
        avatar: user.photoURL || ''
    });
}

// JOIN ROOM

export async function joinRoom(code, user) {
    const snap = await get(ref(db, `rooms/${code}`));

    if (!snap.exists()) {
        return false;
    }

    currentRoom = code;
    currentUser = user;

    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        name: user.displayName || 'Guest',
        avatar: user.photoURL || ''
    });

    return true;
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

    const u1 = onValue(membersRef, snap => {
        const members = snap.val() || {};
        const list = document.getElementById('membersList');

        if (!list) return;

        list.replaceChildren();

        Object.values(members).forEach(member => {
            const li = document.createElement('li');

            if (member.avatar) {
                const img = document.createElement('img');

                img.src = member.avatar;
                img.alt = '';
                img.onerror = () => img.remove();

                li.appendChild(img);
            }

            const name = document.createElement('span');

            name.textContent = member.name || 'Guest';

            li.appendChild(name);
            list.appendChild(li);
        });
    });

    unsubscribers.push(u1);

    // CHAT

    const chatRef = ref(db, `rooms/${code}/chat`);

    const u2 = onValue(chatRef, snap => {
        const messages = snap.val() || {};
        const box = document.getElementById('chatMessages');

        if (!box) return;

        box.replaceChildren();

        const sortedMessages = Object.values(messages)
            .sort((a, b) => (a.at || 0) - (b.at || 0));

        sortedMessages.forEach(message => {
            const div = document.createElement('div');

            div.className = 'chat-msg';

            const name = document.createElement('strong');

            name.textContent = (message.name || 'Guest') + ':';

            const text = document.createTextNode(
                ' ' + (message.text || '')
            );

            div.appendChild(name);
            div.appendChild(text);

            box.appendChild(div);
        });

        box.scrollTop = box.scrollHeight;
    });

    unsubscribers.push(u2);

    // VIDEO STREAM

    const streamRef = ref(db, `rooms/${code}/stream`);

    const u3 = onValue(streamRef, snap => {
        const stream = snap.val();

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

        if (noStream) {
            noStream.classList.add('hidden');
        }

        const targetTime = stream.time || 0;

        const difference = Math.abs(
            player.currentTime - targetTime
        );

        if (difference > 2) {
            player.currentTime = targetTime;
        }

        if (stream.playing) {
            if (player.paused) {
                player.play().catch(error => {
                    console.warn(
                        'Playback requires user interaction:',
                        error
                    );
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

    const snap = await get(
        ref(db, `rooms/${currentRoom}/stream`)
    );

    const stream = snap.val();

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
            console.warn(
                'Playback requires user interaction:',
                error
            );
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
        name: currentUser.displayName || 'Guest',
        text: message,
        at: Date.now()
    });
}
