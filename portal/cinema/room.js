import {
    db,
    ref,
    set,
    get as getData,
    onValue,
    update,
    push,
    remove,
    onDisconnect
} from './firebase-config.js';

let currentRoom = null;
let currentUser = null;
let currentProfile = null;
let currentStreamControllerUid = null;

let unsubscribers = [];
let playerSyncHandlers = [];
let suppressSyncUntil = 0;
let countdownInterval = null;
let countdownTimeout = null;
let lastPublishedAt = 0;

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

    if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
    }

    if (countdownTimeout) {
        clearTimeout(countdownTimeout);
        countdownTimeout = null;
    }
}

function stopPlayerSync() {
    const video = get('videoPlayer');

    if (video) {
        playerSyncHandlers.forEach(({ event, handler }) => {
            video.removeEventListener(event, handler);
        });
    }

    playerSyncHandlers = [];
    lastPublishedAt = 0;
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
    currentStreamControllerUid = null;

    const memberRef = ref(db, `rooms/${code}/members/${user.uid}`);

    await onDisconnect(memberRef).remove();

    // Every new room starts clean.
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

    await addSystemMessage(
        `${currentProfile.name || 'Someone'} created the room and joined.`
    );

    return code;
}

export async function joinRoom(code, user) {
    const snapshot = await getData(ref(db, `rooms/${code}`));

    if (!snapshot.exists()) return false;

    currentUser = user;
    currentProfile = await getUserProfile(user);
    currentRoom = code;

    const memberRef = ref(db, `rooms/${code}/members/${user.uid}`);

    await onDisconnect(memberRef).cancel();
    await onDisconnect(memberRef).remove();

    await set(memberRef, {
        uid: user.uid,
        ...currentProfile,
        joinedAt: Date.now()
    });

    await addSystemMessage(
        `${currentProfile.name || 'Someone'} joined the room.`
    );

    return true;
}

export async function leaveRoom() {
    const room = currentRoom;
    const user = currentUser;
    const profile = currentProfile;

    stopListeners();
    stopPlayerSync();

    if (room && user) {
        const memberRef = ref(db, `rooms/${room}/members/${user.uid}`);

        try {
            await push(ref(db, `rooms/${room}/messages`), {
                type: 'system',
                text: `${profile?.name || 'Someone'} left the room.`,
                timestamp: Date.now()
            });
        } catch (error) {
            console.warn('Could not send leave notification:', error);
        }

        try {
            await onDisconnect(memberRef).cancel();
            await remove(memberRef);
        } catch (error) {
            console.error('Could not remove room member:', error);
            throw error;
        }

        try {
            const membersSnap = await getData(
                ref(db, `rooms/${room}/members`)
            );

            if (
                !membersSnap.exists() ||
                Object.keys(membersSnap.val() || {}).length === 0
            ) {
                await remove(ref(db, `rooms/${room}`));
            }
        } catch (error) {
            console.warn('Could not clean up empty room:', error);
        }
    }

    currentRoom = null;
    currentUser = null;
    currentProfile = null;
    currentStreamControllerUid = null;
}

export async function updateMemberProfile(profile) {
    if (!currentRoom || !currentUser) return;

    currentProfile = { ...profile };

    await update(
        ref(db, `rooms/${currentRoom}/members/${currentUser.uid}`),
        {
            name: profile.name,
            username: profile.username,
            avatar: profile.avatar || ''
        }
    );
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
        image.onerror = () => {
            image.src = fallbackAvatar();
        };

        const details = document.createElement('div');
        details.className = 'member-details';

        const name = document.createElement('strong');
        name.textContent = member.name || 'User';

        const username = document.createElement('small');
        username.textContent = member.username
            ? `@${member.username}`
            : 'Member';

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
        image.onerror = () => {
            image.src = fallbackAvatar();
        };

        const content = document.createElement('div');
        content.className = 'chat-message-content';

        const header = document.createElement('div');
        header.className = 'chat-message-header';

        const author = document.createElement('strong');
        author.textContent = message.username
            ? `@${message.username}`
            : (message.name || 'User');

        const time = document.createElement('small');
        time.textContent = message.timestamp
            ? new Date(message.timestamp).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit'
            })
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

function applyEmbedStream(stream) {
    const iframe = get('embeddedPlayer');
    const player = get('videoPlayer');
    const noStream = get('noStream');
    const status = get('syncStatus');

    if (!iframe || !stream.url) return;

    const src = String(stream.url).trim();

    if (iframe.getAttribute('src') !== src) {
        iframe.setAttribute('src', src);
    }

    iframe.classList.remove('hidden');

    if (player) {
        player.pause();
        player.classList.add('hidden');
    }

    if (noStream) noStream.classList.add('hidden');
    if (status) status.textContent = 'Player loaded';
}

function getTargetPlaybackTime(stream) {
    let targetTime = Number(stream.currentTime) || 0;

    if (stream.paused === false && stream.updatedAt) {
        const elapsed = Math.max(
            0,
            (Date.now() - Number(stream.updatedAt)) / 1000
        );

        targetTime += elapsed;
    }

    return Math.max(0, targetTime);
}

function applyVideoPlaybackState(player, stream) {
    if (!player || !stream) return;

    const targetTime = getTargetPlaybackTime(stream);

    suppressSyncUntil = Date.now() + 1500;

    if (player.readyState >= 1) {
        const duration = Number.isFinite(player.duration)
            ? player.duration
            : Infinity;

        const safeTime = Math.min(targetTime, duration);

        if (Math.abs(player.currentTime - safeTime) > 2.5) {
            try {
                player.currentTime = safeTime;
            } catch (error) {
                console.warn('Could not set playback position:', error);
            }
        }
    } else {
        player.addEventListener('loadedmetadata', () => {
            if (player.getAttribute('src') !== stream.url) return;

            const duration = Number.isFinite(player.duration)
                ? player.duration
                : Infinity;

            const safeTime = Math.min(targetTime, duration);

            try {
                player.currentTime = safeTime;
            } catch (error) {
                console.warn('Could not restore playback position:', error);
            }

            if (stream.paused === false) {
                player.play().catch(error => {
                    console.warn('Autoplay was blocked:', error);
                    const status = get('syncStatus');
                    if (status) status.textContent = 'Press play to start.';
                });
            } else {
                player.pause();
            }
        }, { once: true });

        return;
    }

    if (stream.paused === false) {
        if (player.paused) {
            player.play().catch(error => {
                console.warn('Autoplay was blocked:', error);
                const status = get('syncStatus');
                if (status) status.textContent = 'Press play to start.';
            });
        }
    } else if (!player.paused) {
        player.pause();
    }
}

function applyVideoStream(stream) {
    const player = get('videoPlayer');
    const iframe = get('embeddedPlayer');
    const noStream = get('noStream');
    const status = get('syncStatus');

    if (!player || !stream.url) return;

    const isNewSource = player.getAttribute('src') !== stream.url;

    if (isNewSource) {
        player.src = stream.url;
        player.load();
    }

    player.classList.remove('hidden');

    if (iframe) {
        iframe.src = 'about:blank';
        iframe.classList.add('hidden');
    }

    if (noStream) noStream.classList.add('hidden');

    applyVideoPlaybackState(player, stream);

    if (status) status.textContent = 'Streaming';
}

function applyStream(stream) {
    if (!stream || !stream.url) return;

    if (stream.type === 'embed') {
        applyEmbedStream(stream);
    } else if (stream.type === 'video') {
        applyVideoStream(stream);
    }
}

function listenToCountdown(code) {
    const countdownRef = ref(db, `rooms/${code}/countdown`);

    const unsubscribe = onValue(
        countdownRef,
        snapshot => {
            const data = snapshot.val();

            if (countdownInterval) {
                clearInterval(countdownInterval);
                countdownInterval = null;
            }

            if (countdownTimeout) {
                clearTimeout(countdownTimeout);
                countdownTimeout = null;
            }

            const display = get('countdownDisplay');
            const status = get('syncStatus');

            if (!data || !data.startAt) {
                if (display) display.classList.add('hidden');
                return;
            }

            const updateCountdown = () => {
                const remaining = Math.ceil(
                    (data.startAt - Date.now()) / 1000
                );

                if (remaining <= 0) {
                    if (countdownInterval) {
                        clearInterval(countdownInterval);
                        countdownInterval = null;
                    }

                    if (display) {
                        display.textContent = 'Go!';
                        display.classList.remove('hidden');
                    }

                    if (status) status.textContent = 'Started — enjoy!';

                    countdownTimeout = setTimeout(() => {
                        display?.classList.add('hidden');
                    }, 1000);

                    return;
                }

                if (display) {
                    display.textContent = `Starting in ${remaining}...`;
                    display.classList.remove('hidden');
                }

                if (status) {
                    status.textContent = `Starting in ${remaining}...`;
                }
            };

            updateCountdown();

            if (data.startAt > Date.now()) {
                countdownInterval = setInterval(updateCountdown, 250);
            }
        },
        error => {
            console.error('[MonkeyWatch] Countdown listener failed:', error);
        }
    );

    unsubscribers.push(unsubscribe);
}

export function listenRoom(code, user) {
    stopListeners();
    stopPlayerSync();

    currentRoom = code;
    currentUser = user;
    currentStreamControllerUid = null;

    let receivedInitialStream = false;

    const membersRef = ref(db, `rooms/${code}/members`);

    unsubscribers.push(
        onValue(
            membersRef,
            snapshot => {
                renderMembers(snapshot.val() || {});
            },
            error => {
                console.error('[MonkeyWatch] Members listener failed:', error);
            }
        )
    );

    const messagesRef = ref(db, `rooms/${code}/messages`);

    unsubscribers.push(
        onValue(
            messagesRef,
            snapshot => {
                renderMessages(snapshot.val() || {});
            },
            error => {
                console.error('[MonkeyWatch] Messages listener failed:', error);
            }
        )
    );

    const streamRef = ref(db, `rooms/${code}/stream`);

    unsubscribers.push(
        onValue(
            streamRef,
            snapshot => {
                const stream = snapshot.val();

                if (!receivedInitialStream) {
                    receivedInitialStream = true;
                }

                if (!stream || !stream.url) return;

                currentStreamControllerUid = stream.updatedBy || null;

                console.log('[MonkeyWatch] Firebase stream update:', stream);

                // Do not reapply our own updates to our own player.
                if (stream.updatedBy === currentUser?.uid) return;

                applyStream(stream);
            },
            error => {
                console.error('[MonkeyWatch] Stream listener failed:', error);
                const status = get('syncStatus');
                if (status) status.textContent = 'Could not receive stream.';
            }
        )
    );

    listenToCountdown(code);
}

export async function sendMessage(message) {
    if (!currentRoom || !currentUser) {
        throw new Error('You are not currently in a room.');
    }

    if (!currentProfile) {
        currentProfile = await getUserProfile(currentUser);
    }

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

    const publishState = async (force = false) => {
        if (!currentRoom || !currentUser) return;
        if (Date.now() < suppressSyncUntil) return;

        // Only the person who selected the current stream publishes its state.
        if (currentStreamControllerUid !== currentUser.uid) return;

        const now = Date.now();

        if (!force && now - lastPublishedAt < 2000) return;

        lastPublishedAt = now;

        try {
            await update(ref(db, `rooms/${currentRoom}/stream`), {
                currentTime: Number.isFinite(video.currentTime)
                    ? video.currentTime
                    : 0,
                paused: video.paused,
                updatedAt: now,
                updatedBy: currentUser.uid
            });
        } catch (error) {
            console.error('[MonkeyWatch] Could not sync player state:', error);
        }
    };

    const handleTimeUpdate = () => publishState(false);
    const handlePlaybackChange = () => publishState(true);

    const events = [
        ['timeupdate', handleTimeUpdate],
        ['play', handlePlaybackChange],
        ['pause', handlePlaybackChange],
        ['seeked', handlePlaybackChange],
        ['ended', handlePlaybackChange]
    ];

    events.forEach(([event, handler]) => {
        video.addEventListener(event, handler);

        playerSyncHandlers.push({
            event,
            handler
        });
    });
}

export async function syncPlay(url, time = 0, type = 'embed') {
    if (!currentRoom || !currentUser) {
        throw new Error('You are not currently in a room.');
    }

    if (!url || typeof url !== 'string') {
        throw new Error('A valid player URL is required.');
    }

    currentStreamControllerUid = currentUser.uid;

    const player = get('videoPlayer');
    const isLocalVideo = type === 'video' &&
        player &&
        player.getAttribute('src') === url;

    const streamData = {
        url: url.trim(),
        type,
        currentTime: Number(time) || 0,
        paused: isLocalVideo ? player.paused : false,
        startedAt: Date.now(),
        updatedAt: Date.now(),
        updatedBy: currentUser.uid
    };

    try {
        await set(
            ref(db, `rooms/${currentRoom}/stream`),
            streamData
        );

        console.log('[MonkeyWatch] Stream synced:', streamData);
    } catch (error) {
        console.error('[MonkeyWatch] Firebase stream write failed:', error);
        throw error;
    }
}

export async function startTogether() {
    if (!currentRoom) {
        throw new Error('You are not currently in a room.');
    }

    const startAt = Date.now() + 5000;

    await set(ref(db, `rooms/${currentRoom}/countdown`), {
        startAt,
        triggeredBy: currentUser?.uid || ''
    });
}

export async function syncToHost() {
    if (!currentRoom) {
        throw new Error('You are not currently in a room.');
    }

    const snapshot = await getData(
        ref(db, `rooms/${currentRoom}/stream`)
    );

    if (!snapshot.exists()) {
        const status = get('syncStatus');
        if (status) {
            status.textContent = 'No host playback state is available yet.';
        }
        return;
    }

    const state = snapshot.val();

    currentStreamControllerUid = state.updatedBy || null;
    applyStream(state);

    const status = get('syncStatus');
    if (status) status.textContent = 'Synced to host.';
}
