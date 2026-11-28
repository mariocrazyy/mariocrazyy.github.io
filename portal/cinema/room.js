import { db, ref, set, get, onValue, update, push, remove }
    from './firebase-config.js';
import { auth } from './firebase-config.js';

let currentRoom = null;
let currentUser = null;
let unsubscribers = [];

export async function createRoom(code, user) {
    currentRoom = code;
    currentUser = user;
    await set(ref(db, `rooms/${code}`), {
        host: user.uid,
        createdAt: Date.now(),
        stream: { url: '', time: 0, playing: false },
    });
    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        name: user.displayName || 'Guest',
        avatar: user.photoURL || ''
    });
}

export async function joinRoom(code, user) {
    currentRoom = code;
    currentUser = user;
    const snap = await get(ref(db, `rooms/${code}`));
    if (!snap.exists()) return false;
    await set(ref(db, `rooms/${code}/members/${user.uid}`), {
        name: user.displayName || 'Guest',
        avatar: user.photoURL || ''
    });
    return true;
}

export async function leaveRoom() {
    if (!currentRoom || !currentUser) return;
    await remove(ref(db, `rooms/${currentRoom}/members/${currentUser.uid}`));
    unsubscribers.forEach(fn => fn());
    unsubscribers = [];
    currentRoom = null;
    currentUser = null;
}

export function listenRoom(code, user) {
    currentRoom = code;
    currentUser = user;

    // members
    const membersRef = ref(db, `rooms/${code}/members`);
    const u1 = onValue(membersRef, snap => {
        const members = snap.val() || {};
        const list = document.getElementById('membersList');
        list.innerHTML = '';
        Object.values(members).forEach(m => {
            const li = document.createElement('li');
            li.innerHTML = `<img src="${m.avatar}" onerror="this.style.display='none'"><span>${m.name}</span>`;
            list.appendChild(li);
        });
    });
    unsubscribers.push(u1);

    // chat
    const chatRef = ref(db, `rooms/${code}/chat`);
    const u2 = onValue(chatRef, snap => {
        const msgs = snap.val() || {};
        const box = document.getElementById('chatMessages');
        box.innerHTML = '';
        Object.values(msgs).forEach(m => {
            const div = document.createElement('div');
            div.className = 'chat-msg';
            div.innerHTML = `<strong>${m.name}:</strong> ${m.text}`;
            box.appendChild(div);
        });
        box.scrollTop = box.scrollHeight;
    });
    unsubscribers.push(u2);

    // stream sync — everyone controls
    let isSyncing = false;
    const streamRef = ref(db, `rooms/${code}/stream`);
    const u3 = onValue(streamRef, snap => {
        const stream = snap.val();
        if (!stream || !stream.url) return;
        const player = document.getElementById('videoPlayer');

        if (player.src !== stream.url) {
            player.src = stream.url;
            document.getElementById('noStream').classList.add('hidden');
            player.classList.remove('hidden');
        }

        const diff = Math.abs(player.currentTime - (stream.time || 0));
        isSyncing = true;
        if (diff > 2) player.currentTime = stream.time || 0;
        if (stream.playing && player.paused) player.play();
        if (!stream.playing && !player.paused) player.pause();
        setTimeout(() => { isSyncing = false; }, 500);
    });
    unsubscribers.push(u3);
}

export function enablePlayerSync() {
    const player = document.getElementById('videoPlayer');

    player.addEventListener('play', () => {
        if (!currentRoom) return;
        update(ref(db, `rooms/${currentRoom}/stream`), {
            playing: true,
            time: player.currentTime,
            updatedAt: Date.now()
        });
    });

    player.addEventListener('pause', () => {
        if (!currentRoom) return;
        update(ref(db, `rooms/${currentRoom}/stream`), {
            playing: false,
            time: player.currentTime,
            updatedAt: Date.now()
        });
    });

    player.addEventListener('seeked', () => {
        if (!currentRoom) return;
        update(ref(db, `rooms/${currentRoom}/stream`), {
            time: player.currentTime,
            updatedAt: Date.now()
        });
    });
}

export async function syncPlay(url, time) {
    if (!currentRoom) return;
    await update(ref(db, `rooms/${currentRoom}/stream`), {
        url, time, playing: true, updatedAt: Date.now()
    });
}

export async function syncToHost() {
    if (!currentRoom) return;
    const snap = await get(ref(db, `rooms/${currentRoom}/stream`));
    const stream = snap.val();
    if (!stream) return;
    const player = document.getElementById('videoPlayer');
    player.currentTime = stream.time || 0;
    if (stream.playing) player.play();
}

export async function sendMessage(text) {
    if (!currentRoom || !currentUser) return;
    await push(ref(db, `rooms/${currentRoom}/chat`), {
        name: currentUser.displayName || 'Guest',
        text,
        at: Date.now()
    });
}
