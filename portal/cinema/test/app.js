import {
    auth,
    db,
    googleProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
    updateProfile,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    sendPasswordResetEmail,
    fetchSignInMethodsForEmail,
    deleteUser,
    linkWithPopup,
    verifyBeforeUpdateEmail,
    EmailAuthProvider,
    reauthenticateWithCredential,
    reauthenticateWithPopup,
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
let accountCreationInProgress = false;
let currentItem = null;
let currentSeason = 1;
let currentEpisode = 1;
let currentSeasons = [];
let currentEpisodes = [];

const TMDB_KEY = '72a4d3f43b6f0c1453951bb8e831d70e';
const API_BASE = 'https://mariocrazyygithubio.vercel.app';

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
        avatar.onerror = () => { avatar.src = fallbackAvatar(); };
    }
    if (name) name.textContent = profile.name || 'User';
}

function getAuthErrorMessage(error) {
    switch (error.code) {
        case 'auth/unauthorized-domain': return 'This domain is not authorized in Firebase. Add it under Authentication > Settings > Authorized domains.';
        case 'auth/operation-not-allowed': return 'This sign-in method is disabled. Enable Email/Password or Google under Firebase Authentication > Sign-in method.';
        case 'auth/popup-blocked': return 'Popup blocked. Allow popups for this site.';
        case 'auth/popup-closed-by-user': return 'Sign-in popup closed before completing.';
        case 'auth/network-request-failed': return 'Network error. Check your connection.';
        case 'auth/email-already-in-use': return 'This email is already registered. Sign in instead.';
        case 'auth/invalid-email': return 'Enter a valid email address.';
        case 'auth/weak-password': return 'Your password must be at least 6 characters.';
        case 'auth/invalid-credential': return 'Email or password is incorrect.';
        case 'auth/user-not-found': return 'No account was found with that email.';
        case 'auth/wrong-password': return 'Email or password is incorrect.';
        case 'auth/too-many-requests': return 'Too many attempts. Please wait and try again later.';
        case 'auth/credential-already-in-use': return 'That Google account is already linked to another MonkeyWatch account.';
        case 'auth/provider-already-linked': return 'A Google account is already linked to this account.';
        case 'auth/requires-recent-login': return 'Please sign out and sign back in, then try this change again.';
        case 'auth/operation-not-supported-in-this-environment': return 'This account action is not supported in this browser environment.';
        default: return error.message || error.code || 'An unexpected authentication error occurred.';
    }
}

function setAuthStatus(message, isError = false) {
    const status = get('authStatus');
    if (!status) return;
    status.textContent = message;
    status.style.color = isError ? '#e28b7e' : '#b19b88';
}

function setFieldStatus(id, message, isError = false) {
    const status = get(id);
    if (!status) return;
    status.textContent = message;
    status.style.color = isError ? '#e28b7e' : '#b19b88';
}

function showAuthView(view) {
    get('signInView')?.classList.toggle('hidden', view !== 'signIn');
    get('signUpView')?.classList.toggle('hidden', view !== 'signUp');
    setAuthStatus('');
}

async function isUsernameAvailable(username, currentUid) {
    const snapshot = await getData(ref(db, `usernames/${username}`));
    if (!snapshot.exists()) return true;
    return snapshot.val() === currentUid;
}

async function reserveUsername(username, uid) {
    const result = await runTransaction(
        ref(db, `usernames/${username}`),
        current => {
            if (current === null || current === uid) return uid;
            return;
        }
    );
    if (!result.committed || result.snapshot.val() !== uid)
        throw new Error(`@${username} is already taken.`);
}

async function releaseOldUsername(username, uid) {
    if (!username) return;
    const usernameRef = ref(db, `usernames/${username}`);
    const snapshot = await getData(usernameRef);
    if (snapshot.exists() && snapshot.val() === uid) await remove(usernameRef);
}

onAuthStateChanged(auth, async user => {
    if (!user) {
        savedProfile = null;
        selectedAvatar = '';
        show('auth');
        return;
    }

    // The sign-up handler writes the initial profile before switching to the lobby.
    if (accountCreationInProgress) return;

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

get('showSignUpBtn')?.addEventListener('click', () => showAuthView('signUp'));
get('backToSignInBtn')?.addEventListener('click', () => showAuthView('signIn'));

get('googleBtn')?.addEventListener('click', async () => {
    const button = get('googleBtn');
    try {
        if (button) { button.disabled = true; button.textContent = 'Signing in...'; }
        setAuthStatus('Opening Google sign-in...');
        await signInWithPopup(auth, googleProvider);
    } catch (error) {
        setAuthStatus(getAuthErrorMessage(error), true);
    } finally {
        if (button) { button.disabled = false; button.textContent = 'Continue with Google'; }
    }
});

get('signInBtn')?.addEventListener('click', async () => {
    const email = get('signInEmail')?.value.trim() || '';
    const password = get('signInPassword')?.value || '';
    const button = get('signInBtn');

    if (!email || !password) {
        setAuthStatus('Enter your email and password.', true);
        return;
    }

    try {
        button.disabled = true;
        button.textContent = 'Signing in...';
        setAuthStatus('Signing in...');
        await signInWithEmailAndPassword(auth, email, password);
        setAuthStatus('Signed in successfully.');
    } catch (error) {
        setAuthStatus(getAuthErrorMessage(error), true);
    } finally {
        button.disabled = false;
        button.textContent = 'Sign in';
    }
});

get('signInPassword')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') get('signInBtn')?.click();
});

get('forgotPasswordBtn')?.addEventListener('click', async () => {
    const email = get('signInEmail')?.value.trim() || '';
    if (!email) {
        setAuthStatus('Enter your email address first, then choose Forgot password.', true);
        get('signInEmail')?.focus();
        return;
    }

    try {
        await sendPasswordResetEmail(auth, email);
        setAuthStatus('If an account exists for this email, a password-reset link has been sent.');
    } catch (error) {
        if (error.code === 'auth/user-not-found') {
            setAuthStatus('If an account exists for this email, a password-reset link has been sent.');
        } else {
            setAuthStatus(getAuthErrorMessage(error), true);
        }
    }
});

let signUpUsernameTimer = null;
let signUpEmailTimer = null;

get('signUpUsernameInput')?.addEventListener('input', event => {
    const username = event.target.value.trim().toLowerCase();
    clearTimeout(signUpUsernameTimer);

    if (!username) {
        setFieldStatus('signUpUsernameStatus', '3–20 characters: lowercase letters, numbers, and underscores.');
        return;
    }
    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        setFieldStatus('signUpUsernameStatus', 'Use 3–20 lowercase letters, numbers, or underscores.', true);
        return;
    }

    setFieldStatus('signUpUsernameStatus', 'Checking username...');
    signUpUsernameTimer = setTimeout(async () => {
        try {
            const available = await isUsernameAvailable(username, null);
            if (get('signUpUsernameInput')?.value.trim().toLowerCase() !== username) return;
            setFieldStatus(
                'signUpUsernameStatus',
                available ? `@${username} is available.` : `@${username} is already taken.`,
                !available
            );
        } catch (error) {
            console.error('Sign-up username check failed:', error);
            setFieldStatus('signUpUsernameStatus', 'Could not check username availability.', true);
        }
    }, 450);
});

get('signUpEmailInput')?.addEventListener('input', event => {
    const email = event.target.value.trim();
    clearTimeout(signUpEmailTimer);

    if (!email) {
        setFieldStatus('signUpEmailStatus', '');
        return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setFieldStatus('signUpEmailStatus', 'Enter a valid email address.', true);
        return;
    }

    setFieldStatus('signUpEmailStatus', 'Checking email...');
    signUpEmailTimer = setTimeout(async () => {
        try {
            const methods = await fetchSignInMethodsForEmail(auth, email);
            if (get('signUpEmailInput')?.value.trim() !== email) return;
            if (methods.length) {
                setFieldStatus('signUpEmailStatus', 'This email is already registered.', true);
            } else {
                setFieldStatus('signUpEmailStatus', 'No existing sign-in method was found for this email.');
            }
        } catch (error) {
            console.error('Email availability check failed:', error);
            setFieldStatus('signUpEmailStatus', 'Could not check this email right now.');
        }
    }, 500);
});

get('signUpBtn')?.addEventListener('click', async () => {
    const username = get('signUpUsernameInput')?.value.trim().toLowerCase() || '';
    const email = get('signUpEmailInput')?.value.trim() || '';
    const password = get('signUpPasswordInput')?.value || '';
    const button = get('signUpBtn');

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
        setAuthStatus('Username must be 3–20 characters using lowercase letters, numbers, or underscores.', true);
        return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        setAuthStatus('Enter a valid email address.', true);
        return;
    }
    if (password.length < 6) {
        setAuthStatus('Password must be at least 6 characters.', true);
        return;
    }

    let createdUser = null;
    let usernameReserved = false;
    accountCreationInProgress = true;

    try {
        button.disabled = true;
        button.textContent = 'Creating account...';
        setAuthStatus('Checking username...');

        if (!(await isUsernameAvailable(username, null))) {
            throw new Error(`@${username} is already taken.`);
        }

        setAuthStatus('Creating your account...');
        const credential = await createUserWithEmailAndPassword(auth, email, password);
        createdUser = credential.user;

        // Claim the username atomically so two people cannot register the same one.
        await reserveUsername(username, createdUser.uid);
        usernameReserved = true;

        const profile = {
            name: username,
            username,
            avatar: createdUser.photoURL || ''
        };

        await setData(ref(db, `users/${createdUser.uid}`), profile);

        try {
            await updateProfile(createdUser, { displayName: username });
        } catch (error) {
            console.warn('Could not update the Firebase display name:', error);
        }

        savedProfile = profile;
        updateUserDisplay(profile);
        setAuthStatus('Account created successfully.');
        show('lobby');
    } catch (error) {
        console.error('Sign-up failed:', error);

        if (createdUser) {
            if (usernameReserved) {
                try { await releaseOldUsername(username, createdUser.uid); }
                catch (cleanupError) { console.error('Username cleanup failed:', cleanupError); }
            }
            try {
                await deleteUser(createdUser);
            } catch (cleanupError) {
                console.error('Could not roll back the newly created account:', cleanupError);
                try { await signOut(auth); } catch (signOutError) { console.error(signOutError); }
            }
        }

        const message = error.message?.startsWith('@')
            ? error.message
            : getAuthErrorMessage(error);
        setAuthStatus(message, true);
    } finally {
        accountCreationInProgress = false;
        button.disabled = false;
        button.textContent = 'Create account';
    }
});

get('signUpPasswordInput')?.addEventListener('keydown', event => {
    if (event.key === 'Enter') get('signUpBtn')?.click();
});

get('signOutBtn')?.addEventListener('click', async () => {
    try { await leaveRoom(); await signOut(auth); }
    catch (error) { showError(`Could not sign out: ${error.message}`); }
});

function setProfileStatus(message, isError = false) {
    const status = get('profileSettingsStatus');
    if (!status) return;
    status.textContent = message;
    status.style.color = isError ? '#e28b7e' : '#b19b88';
}

function updateAccountSettingsUI(user) {
    if (!user) return;
    const emailLabel = get('accountEmailLabel');
    const googleStatus = get('googleLinkStatus');
    const googleButton = get('linkGoogleBtn');
    const hasGoogle = user.providerData?.some(provider => provider.providerId === 'google.com');
    if (emailLabel) emailLabel.textContent = `Current email: ${user.email || 'Not available'}`;
    if (googleStatus) googleStatus.textContent = hasGoogle
        ? 'Google is linked to this MonkeyWatch account.'
        : 'Google is not linked yet.';
    if (googleButton) {
        googleButton.textContent = hasGoogle ? 'Google linked' : 'Link Google';
        googleButton.disabled = Boolean(hasGoogle);
    }
    const passwordInput = get('accountReauthPasswordInput');
    if (passwordInput) {
        const hasPassword = user.providerData?.some(provider => provider.providerId === 'password');
        passwordInput.classList.toggle('hidden', !(hasPassword && !user.providerData?.some(provider => provider.providerId === 'google.com')));
    }
}

const accountActionSettings = {
    url: 'https://mariosnet.mooo.com/portal/cinema/',
    handleCodeInApp: false
};

get('resetAccountPasswordBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;
    if (!user?.email) { setProfileStatus('This account does not have an email address.', true); return; }
    const button = get('resetAccountPasswordBtn');
    try {
        button.disabled = true;
        button.textContent = 'Sending...';
        await sendPasswordResetEmail(auth, user.email, accountActionSettings);
        setProfileStatus(`A password reset email has been sent to ${user.email}.`);
    } catch (error) {
        console.error('Password reset request failed:', error);
        setProfileStatus(getAuthErrorMessage(error), true);
    } finally {
        button.disabled = false;
        button.textContent = 'Reset password';
    }
});

get('linkGoogleBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;
    const button = get('linkGoogleBtn');
    if (!user || !button) return;
    if (user.providerData?.some(provider => provider.providerId === 'google.com')) {
        setProfileStatus('A Google account is already linked.');
        updateAccountSettingsUI(user);
        return;
    }
    try {
        button.disabled = true;
        button.textContent = 'Connecting...';
        setProfileStatus('Complete the Google sign-in popup to link your account.');
        const result = await linkWithPopup(user, googleProvider);
        await result.user.reload();
        updateAccountSettingsUI(auth.currentUser);
        setProfileStatus('Google account linked successfully. You can now use Google to sign in to this same MonkeyWatch account.');
    } catch (error) {
        console.error('Google account linking failed:', error);
        setProfileStatus(getAuthErrorMessage(error), true);
    } finally {
        updateAccountSettingsUI(auth.currentUser);
    }
});

get('changeAccountEmailBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;
    const newEmail = get('newAccountEmailInput')?.value.trim() || '';
    const password = get('accountReauthPasswordInput')?.value || '';
    const button = get('changeAccountEmailBtn');
    if (!user || !button) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        setProfileStatus('Enter a valid new email address.', true);
        return;
    }
    if (newEmail.toLowerCase() === user.email?.toLowerCase()) {
        setProfileStatus('That is already your current email address.', true);
        return;
    }
    const hasPassword = user.providerData?.some(provider => provider.providerId === 'password');
    const hasGoogle = user.providerData?.some(provider => provider.providerId === 'google.com');
    if (hasPassword && !password) {
        setProfileStatus('Enter your current password to confirm this change.', true);
        get('accountReauthPasswordInput')?.focus();
        return;
    }
    try {
        button.disabled = true;
        button.textContent = 'Sending...';
        if (hasGoogle) {
            await reauthenticateWithPopup(user, googleProvider);
        } else if (hasPassword) {
            const credential = EmailAuthProvider.credential(user.email, password);
            await reauthenticateWithCredential(user, credential);
        }
        await verifyBeforeUpdateEmail(user, newEmail, accountActionSettings);
        setProfileStatus(`A verification link was sent to ${newEmail}. Your account email changes after you confirm it.`);
        get('newAccountEmailInput').value = '';
        get('accountReauthPasswordInput').value = '';
    } catch (error) {
        console.error('Email change request failed:', error);
        setProfileStatus(getAuthErrorMessage(error), true);
    } finally {
        button.disabled = false;
        button.textContent = 'Send email change link';
    }
});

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
    if (!nameInput || !usernameInput || !preview || !modal) return;
    nameInput.value = profile.name || user.displayName || '';
    usernameInput.value = profile.username || '';
    selectedAvatar = profile.avatar || user.photoURL || '';
    preview.src = selectedAvatar || fallbackAvatar();
    preview.onerror = () => { preview.src = fallbackAvatar(); };
    if (fileName) fileName.textContent = 'No file selected';
    if (fileInput) fileInput.value = '';
    setProfileStatus('');
    updateAccountSettingsUI(user);
    modal.classList.remove('hidden');
}

get('profileSettingsBtn')?.addEventListener('click', openProfileSettings);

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
        if (preview) preview.src = selectedAvatar;
        const fileName = get('profileAvatarFileName');
        if (fileName) fileName.textContent = file.name;
        setProfileStatus('Profile picture selected.');
    };
    reader.onerror = () => { setProfileStatus('Could not read the selected image.', true); };
    reader.readAsDataURL(file);
});

let usernameCheckTimer = null;

get('profileUsernameInput')?.addEventListener('input', event => {
    const username = event.target.value.trim().toLowerCase();
    clearTimeout(usernameCheckTimer);
    if (!username || !/^[a-z0-9_]{3,20}$/.test(username)) { setProfileStatus(''); return; }
    setProfileStatus('Checking username...');
    usernameCheckTimer = setTimeout(async () => {
        try {
            const available = await isUsernameAvailable(username, auth.currentUser?.uid);
            if (get('profileUsernameInput')?.value.trim().toLowerCase() !== username) return;
            setProfileStatus(
                available ? `@${username} is available.` : `@${username} is already taken.`,
                !available
            );
        } catch (error) {
            console.error('Username check failed:', error);
            setProfileStatus('Could not check username availability.', true);
        }
    }, 500);
});

get('saveProfileBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;
    if (!user) { setProfileStatus('You must be signed in.', true); return; }
    const button = get('saveProfileBtn');
    const nameInput = get('profileNameInput');
    const usernameInput = get('profileUsernameInput');
    if (!button || !nameInput || !usernameInput) { setProfileStatus('Profile settings elements are missing.', true); return; }
    const name = nameInput.value.trim();
    const username = usernameInput.value.trim().toLowerCase();
    const avatar = selectedAvatar || '';
    if (!name || name.length > 30) { setProfileStatus('Display name must be between 1 and 30 characters.', true); return; }
    if (!/^[a-z0-9_]{3,20}$/.test(username)) { setProfileStatus('Username must be 3–20 characters using lowercase letters, numbers, or underscores.', true); return; }
    button.disabled = true;
    button.textContent = 'Saving...';
    const oldUsername = savedProfile?.username || '';
    const profile = { name, username, avatar };
    try {
        setProfileStatus('Checking username...');
        await reserveUsername(username, user.uid);
        setProfileStatus('Saving profile...');
        try {
            await updateData(ref(db, `users/${user.uid}`), profile);
        } catch (error) {
            if (username !== oldUsername) {
                try { await releaseOldUsername(username, user.uid); }
                catch (cleanupError) { console.error('Username cleanup failed:', cleanupError); }
            }
            throw error;
        }
        try {
            await updateProfile(user, {
                displayName: name,
                photoURL: avatar && !avatar.startsWith('data:') ? avatar : null
            });
        } catch (error) { console.warn('Firebase Auth profile update failed:', error); }
        if (oldUsername && oldUsername !== username) {
            try { await releaseOldUsername(oldUsername, user.uid); }
            catch (error) { console.error('Could not release old username:', error); }
        }
        savedProfile = profile;
        updateUserDisplay(profile);
        try { await updateMemberProfile(profile); }
        catch (error) { console.warn('Could not update room profile:', error); }
        setProfileStatus('Profile saved successfully.');
        get('profileSettingsModal')?.classList.add('hidden');
    } catch (error) {
        console.error('Profile save failed:', error);
        setProfileStatus(`Could not save profile: ${error.message || 'Unknown error'}`, true);
    } finally {
        button.disabled = false;
        button.textContent = 'Save changes';
    }
});

get('createRoomBtn')?.addEventListener('click', async () => {
    const user = auth.currentUser;
    if (!user) return;
    try {
        const code = Math.random().toString(36).substring(2, 8).toUpperCase();
        await createRoom(code, user);
        enterRoomScreen(code);
    } catch (error) { showError(`Could not create room: ${error.message}`); }
});

get('joinRoomBtn')?.addEventListener('click', async () => {
    const code = get('roomCodeInput')?.value.trim().toUpperCase();
    if (!code || !auth.currentUser) return;
    try {
        const success = await joinRoom(code, auth.currentUser);
        if (success) enterRoomScreen(code);
        else alert('Room not found.');
    } catch (error) { showError(`Could not join room: ${error.message}`); }
});

get('copyCodeBtn')?.addEventListener('click', async () => {
    const code = get('roomCodeDisplay')?.textContent;
    if (!code) return;
    try { await navigator.clipboard.writeText(code); }
    catch { showError('Could not copy the room code.'); }
});

get('leaveRoomBtn')?.addEventListener('click', async () => {
    try { await leaveRoom(); show('lobby'); }
    catch (error) { showError(`Could not leave room: ${error.message}`); }
});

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
        if (!response.ok) throw new Error(`TMDB returned HTTP ${response.status}`);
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
    if (!filtered.length) { box.textContent = 'No results found.'; return; }
    filtered.forEach(item => {
        const result = document.createElement('div');
        result.className = 'result-item';
        const image = document.createElement('img');
        if (item.poster_path) {
            image.src = `https://image.tmdb.org/t/p/w92${item.poster_path}`;
            image.alt = '';
            image.onerror = () => { image.style.display = 'none'; };
        } else { image.style.display = 'none'; }
        const details = document.createElement('div');
        const title = document.createElement('strong');
        title.textContent = item.title || item.name || 'Untitled';
        const subtitle = document.createElement('small');
        const year = (item.release_date || item.first_air_date || '').slice(0, 4);
        subtitle.textContent = `${item.media_type === 'tv' ? 'TV Show' : 'Movie'} · ${year}`;
        details.append(title, subtitle);
        result.append(image, details);
        result.addEventListener('click', () => selectTitle(item));
        box.appendChild(result);
    });
}

async function selectTitle(item) {
    currentItem = item;
    currentSeason = 1;
    currentEpisode = 1;
    get('searchResults')?.classList.add('hidden');
    const sidebar = get('episodeSidebar');
    const seasonSelect = get('seasonSelect');
    const episodeList = get('episodeList');
    if (item.media_type !== 'tv') {
        sidebar?.classList.add('hidden');
        if (seasonSelect) seasonSelect.replaceChildren();
        if (episodeList) episodeList.replaceChildren();
        currentSeasons = [];
        currentEpisodes = [];
        await loadStream(item);
        return;
    }
    sidebar?.classList.remove('hidden');
    if (seasonSelect) {
        seasonSelect.disabled = true;
        seasonSelect.replaceChildren();
        const loadingOption = document.createElement('option');
        loadingOption.textContent = 'Loading seasons...';
        loadingOption.value = '';
        seasonSelect.appendChild(loadingOption);
    }
    if (episodeList) episodeList.textContent = 'Loading seasons...';
    try {
        const response = await fetch(
            `https://api.themoviedb.org/3/tv/${item.id}?api_key=${TMDB_KEY}`
        );
        if (!response.ok) throw new Error(`TMDB returned HTTP ${response.status}`);
        const data = await response.json();
        currentSeasons = (data.seasons || []).filter(
            season => season.season_number > 0 && season.episode_count > 0
        );
        if (!currentSeasons.length) {
            if (episodeList) episodeList.textContent = 'No seasons found.';
            if (seasonSelect) seasonSelect.disabled = true;
            return;
        }
        if (seasonSelect) {
            seasonSelect.replaceChildren();
            currentSeasons.forEach(season => {
                const option = document.createElement('option');
                option.value = season.season_number;
                option.textContent = season.name || `Season ${season.season_number}`;
                seasonSelect.appendChild(option);
            });
            seasonSelect.disabled = false;
        }
        const firstSeason = currentSeasons[0];
        currentSeason = firstSeason.season_number;
        if (seasonSelect) seasonSelect.value = String(currentSeason);
        await loadSeasonEpisodes(item, currentSeason, true);
    } catch (error) {
        console.error('Could not load TV seasons:', error);
        if (episodeList) episodeList.textContent = 'Could not load seasons.';
        if (seasonSelect) seasonSelect.disabled = true;
        const status = get('syncStatus');
        if (status) status.textContent = 'Could not load TV show seasons.';
    }
}

async function loadSeasonEpisodes(item, seasonNumber, autoPlay = true) {
    const episodeList = get('episodeList');
    if (!item || item.media_type !== 'tv') return;
    currentSeason = Number(seasonNumber);
    currentEpisodes = [];
    if (episodeList) episodeList.textContent = 'Loading episodes...';
    try {
        const response = await fetch(
            `https://api.themoviedb.org/3/tv/${item.id}/season/${currentSeason}?api_key=${TMDB_KEY}`
        );
        if (!response.ok) throw new Error(`TMDB returned HTTP ${response.status}`);
        const data = await response.json();
        currentEpisodes = data.episodes || [];
        if (!currentEpisodes.length) {
            if (episodeList) episodeList.textContent = 'No episodes found.';
            return;
        }
        renderEpisodes(currentEpisodes, currentSeason);
        if (autoPlay) {
            const firstEpisode = currentEpisodes[0];
            currentEpisode = firstEpisode.episode_number;
            await loadStream(item, currentSeason, currentEpisode);
        }
    } catch (error) {
        console.error('Could not load episodes:', error);
        if (episodeList) episodeList.textContent = 'Could not load episodes.';
        const status = get('syncStatus');
        if (status) status.textContent = 'Could not load episodes.';
    }
}

function renderEpisodes(episodes, seasonNumber) {
    const episodeList = get('episodeList');
    if (!episodeList) return;
    episodeList.replaceChildren();
    episodes.forEach(episode => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'episode-item';
        button.dataset.episodeNumber = episode.episode_number;
        const number = document.createElement('strong');
        number.textContent = `Episode ${episode.episode_number}`;
        const title = document.createElement('span');
        title.textContent = episode.name || 'Untitled episode';
        const details = document.createElement('small');
        details.textContent = episode.runtime ? `${episode.runtime} min` : '';
        button.append(number, title, details);
        button.addEventListener('click', () => {
            if (!currentItem) return;
            loadStream(currentItem, seasonNumber, episode.episode_number);
        });
        episodeList.appendChild(button);
    });
}

get('seasonSelect')?.addEventListener('change', event => {
    const seasonNumber = Number(event.target.value);
    if (!currentItem || !seasonNumber) return;
    loadSeasonEpisodes(currentItem, seasonNumber, true);
});

async function getStreamSource(item, season, episode) {
    const status = get('syncStatus');
    const type = item.media_type === 'tv' ? 'tv' : 'movie';
    let imdbId = null;
    try {
        const extRes = await fetch(
            `https://api.themoviedb.org/3/${type}/${item.id}/external_ids?api_key=${TMDB_KEY}`
        );
        const extData = await extRes.json();
        imdbId = extData.imdb_id;
    } catch (error) {
        console.error('Could not fetch IMDB id:', error);
        return { type: null, url: null };
    }
    if (!imdbId) return { type: null, url: null };
    if (status) status.textContent = 'Fetching stream...';

    try {
        const apiUrl = type === 'tv'
            ? `${API_BASE}/vidsrc/${imdbId}?s=${season}&e=${episode}`
            : `${API_BASE}/vidsrc/${imdbId}`;
        const res = await fetch(apiUrl);
        if (!res.ok) throw new Error(`API ${res.status}`);
        const data = await res.json();
        const streams = data.streams || [];
        const best = streams.find(s => s.stream_url) || streams[0];
        if (best?.stream_url) {
            return { type: 'video', url: best.stream_url };
        }
    } catch (e) {
        console.warn('vidsrc API failed, falling back to embed:', e);
    }

    // fallback embed
    const url = type === 'tv'
        ? `https://vidsrc.me/embed/tv?imdb=${imdbId}&season=${season}&episode=${episode}`
        : `https://vidsrc.me/embed/movie?imdb=${imdbId}`;
    return { type: 'embed', url };
}

async function loadStream(item, season = 1, episode = 1) {
    const status = get('syncStatus');
    const player = get('videoPlayer');
    const iframe = get('embeddedPlayer');
    const noStream = get('noStream');
    get('searchResults')?.classList.add('hidden');
    currentItem = item;
    currentSeason = season;
    currentEpisode = episode;
    const type = item.media_type === 'tv' ? 'tv' : 'movie';
    player?.pause();
    if (player) {
        player.removeAttribute('src');
        player.load();
        player.classList.add('hidden');
    }
    if (iframe) {
        iframe.src = 'about:blank';
        iframe.classList.add('hidden');
    }
    noStream?.classList.remove('hidden');
    if (status) status.textContent = 'Checking playback source...';
    try {
        const stream = await getStreamSource(item, season, episode);
        if (stream?.type === 'video' && stream.url) {
            if (!player) throw new Error('Video player element is missing.');
            player.src = stream.url;
            player.volume = 1.0;
            player.classList.remove('hidden');
            noStream?.classList.add('hidden');
            player.onerror = () => {
                if (status) status.textContent = 'This video format is not supported.';
            };
            player.load();
            player.play();
            if (status) status.textContent = 'Streaming';
            const { syncPlay } = await import('./room.js');
            await syncPlay(stream.url, 0, 'video');
        } else if (stream?.type === 'embed' && stream.url) {
            if (!iframe) throw new Error('Embedded player element is missing.');
            iframe.src = stream.url;
            iframe.classList.remove('hidden');
            noStream?.classList.add('hidden');
            if (status) status.textContent = 'Player loaded';
            const { syncPlay } = await import('./room.js');
            await syncPlay(stream.url, 0, 'embed');
        } else {
            if (status) status.textContent = 'No streams found for this title.';
        }
    } catch (error) {
        console.error('Could not load playback source:', error);
        if (status) status.textContent = `Could not load: ${error.message}`;
    }
    if (type === 'tv') {
        get('episodeSidebar')?.classList.remove('hidden');
        get('episodeList')?.querySelectorAll('.episode-item').forEach(button => {
            button.classList.toggle(
                'active',
                Number(button.dataset.episodeNumber) === Number(episode)
            );
        });
    } else {
        get('episodeSidebar')?.classList.add('hidden');
    }
}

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
    } catch (error) { showError(`Could not send message: ${error.message}`); }
}

get('syncBtn')?.addEventListener('click', async () => {
    try {
        const { syncToHost } = await import('./room.js');
        await syncToHost();
    } catch (error) { showError(`Could not synchronize player: ${error.message}`); }
});

get('startTogetherBtn')?.addEventListener('click', async () => {
    try {
        const { startTogether } = await import('./room.js');
        await startTogether();
    } catch (error) { showError(`Could not start countdown: ${error.message}`); }
});

export function enterRoomScreen(code) {
    const display = get('roomCodeDisplay');
    if (display) display.textContent = code;
    show('room');
    import('./room.js')
        .then(({ listenRoom, enablePlayerSync }) => {
            listenRoom(code, auth.currentUser);
            enablePlayerSync();
        })
        .catch(error => { showError(`Could not load room: ${error.message}`); });
}
