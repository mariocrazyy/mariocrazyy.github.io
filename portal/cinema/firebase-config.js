import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";

import {
    getAuth,
    GoogleAuthProvider,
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
    reauthenticateWithPopup
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

import {
    getDatabase,
    ref,
    set,
    get,
    onValue,
    update,
    push,
    remove,
    runTransaction,
    onDisconnect
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";

const firebaseConfig = {
    apiKey: "AIzaSyBGEa0nP_OZhOYSkv1x3Ra7ZTmR8HniYE4",
    authDomain: "cinema-9faf8.firebaseapp.com",
    databaseURL: "https://cinema-9faf8-default-rtdb.firebaseio.com",
    projectId: "cinema-9faf8",
    storageBucket: "cinema-9faf8.firebasestorage.app",
    messagingSenderId: "157511138633",
    appId: "1:157511138633:web:8fb2a0421d4bd686876e98",
    measurementId: "G-MQ9Y5EB6X9"
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);
export const googleProvider = new GoogleAuthProvider();

export {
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
    set,
    get,
    onValue,
    update,
    push,
    remove,
    runTransaction,
    onDisconnect
};
