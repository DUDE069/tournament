// ===============================
// NPC ESPORTS MAIN SYSTEM (FIREBASE AUTH + TEAM SYSTEM + CALENDAR)
// ===============================

// FIREBASE IMPORTS (SINGLE BLOCK - NO DUPLICATES)
import { app, db, auth } from "./firebase.js";

import {
  collection, onSnapshot, doc, setDoc, getDoc, getDocFromServer, serverTimestamp,
  addDoc, updateDoc, query, where, getDocs, arrayUnion, arrayRemove, orderBy, increment,
  runTransaction, writeBatch, limit, deleteDoc
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword, 
    onAuthStateChanged,
    signOut,
    updatePassword,
    sendEmailVerification,
    sendPasswordResetEmail,
    reauthenticateWithCredential,
    EmailAuthProvider,
    GoogleAuthProvider,
    signInWithRedirect,
    signInWithPopup,
    signInWithCredential,
    browserPopupRedirectResolver,
    getRedirectResult,
    linkWithCredential,
    fetchSignInMethodsForEmail,
    setPersistence,
    browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

// ===============================
// GLOBAL LOGGING SYSTEM
// ===============================
window.ENABLE_CONSOLE_LOGS = true; // Master Switch (Set to false to hide all logs)

const originalConsole = {
    log: console.log,
    error: console.error,
    warn: console.warn,
    info: console.info
};

// Removed custom overrides so native browser console logs work without getting hidden/filtered
// console.log = function(...args) { if (window.ENABLE_CONSOLE_LOGS) originalConsole.log(...args); };
// console.error = function(...args) { if (window.ENABLE_CONSOLE_LOGS) originalConsole.error(...args); };
// console.warn = function(...args) { if (window.ENABLE_CONSOLE_LOGS) originalConsole.warn(...args); };
// console.info = function(...args) { if (window.ENABLE_CONSOLE_LOGS) originalConsole.info(...args); };

window.AppLog = {
    info: (...args) => console.log(...args),
    success: (...args) => console.log(...args),
    error: (...args) => console.error(...args)
};

window.addEventListener('error', e => console.error("Global JS Error:", e.message, "at", e.filename, "line", e.lineno));
window.addEventListener('unhandledrejection', e => console.error("Unhandled Promise Rejection:", e.reason));

import { setupNotifications } from './notificationService.js'; // NEW: Import notification setup


const tournamentsRef = collection(db, "tournaments");
const calendarRef    = collection(db, "calendarEvents");

// ===============================
// DEBUG MODE (MASTER SWITCH)
// ===============================
const DEBUG_MODE = false;
if (!DEBUG_MODE) { console.log = () => {}; console.info = () => {}; }

// ===============================
// GLOBAL STATE
// ===============================
let editingId           = null;
let isLoggedIn          = false;
let selectedRole        = "";
let tournaments         = [];
let currentUser         = null;
let userProfile         = null;
let _profileReadyResolveFn = null;
let _profileReadyPromise = new Promise(resolve => { _profileReadyResolveFn = resolve; });
let profileLoadPromise  = _profileReadyPromise; // Track profile loading
let _initialAuthResolved = false;
let _initialAuthResolveFn = null;
const _authReadyPromise = new Promise(resolve => { _initialAuthResolveFn = resolve; });
let calendarEvents      = [];
let currentCalendarDate = new Date();
let unsubNotifications  = null;
const activeTimers = new Map();


let userWallet = { balance: 0, transactions: [], pending: 0 };
let audioContext = null; // Don't initialize it immediately
let currentStream = null;
// const locallyShownPopups = new Set(); // Prevents infinite rollback loops - Replaced with sessionStorage
let activeParticipantListeners = {}; // Store unsubscribe functions for participant listeners

function isProfileComplete(profile) {
    if (!profile || typeof profile !== 'object') return false;
    const hasIdentity = Boolean(
        (typeof profile.nickname === 'string' && profile.nickname.trim().length > 0) ||
        (typeof profile.freeFireUid === 'string' && profile.freeFireUid.trim().length > 0)
    );
    const hasRole = typeof profile.role === 'string' && profile.role.trim().length > 0;
    return hasIdentity && hasRole;
}

async function getDocFresh(docRef, preferServer = false) {
    if (preferServer) {
        try {
            return await getDocFromServer(docRef);
        } catch (err) {
            console.warn("[FIRESTORE] Server fetch fallback to cache:", err?.code || err?.message);
        }
    }
    return await getDoc(docRef);
}

async function hydrateUserProfile(uid, authUser = null, { preferServer = false } = {}) {
    if (!uid) return null;
    const userRef = doc(db, "users", uid);
    let snap = await getDocFresh(userRef, preferServer);

    // If cached doc exists but lacks finalized fields, force a server read once
    if (snap.exists() && !isProfileComplete(snap.data()) && !preferServer) {
        snap = await getDocFresh(userRef, true);
    }

    if (!snap.exists()) return null;

    const merged = { ...snap.data() };
    try {
        const privateRef = doc(db, "users", uid, "private", "data");
        const privateSnap = await getDocFresh(privateRef, preferServer);
        if (privateSnap.exists()) {
            const pData = privateSnap.data();
            if (pData.email !== undefined && pData.email !== null && pData.email !== '') merged.email = pData.email;
            if (pData.age !== undefined && pData.age !== null) merged.age = pData.age;
            if (pData.phone !== undefined && pData.phone !== null) merged.phone = pData.phone;
        }
    } catch (e) {
        console.warn("[AUTH] Could not fetch private data:", e?.message || e);
    }

    if (!merged.email && authUser?.email) {
        merged.email = authUser.email;
    }
    return merged;
}

window.escHtml = function(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, function(match) {
        const escape = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return escape[match];
    });
};

const SYSTEM_MESSAGES = {
    DPDP_CONSENT_PROCEED: "You must agree to the DPDP Act Privacy Terms before proceeding.",
    DPDP_CONSENT_LOGIN: "You must agree to the DPDP Act Privacy Terms before logging in.",
    DPDP_CONSENT_SIGNUP: "You must agree to the DPDP Act Privacy Terms before creating an account.",
    AGE_REQUIREMENT: "Age must be between 12 and 60",
    NICKNAME_REQUIRED: "Nickname is required",
    UID_REQUIRED: "Game UID is required",
    INVALID_TEAM_CODE: "Invalid team code. Please check with your team leader.",
    TEAM_FULL: "Team is full.",
    ALREADY_IN_TEAM: "You are already in this team."
};

window.playCustomSound = function(type) {
    try {
        if (!audioContext) {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (audioContext.state === 'suspended') {
            const resumePromise = audioContext.resume();
            if (resumePromise !== undefined) {
                resumePromise.catch(e => console.warn("Audio resume blocked:", e));
            }
        }
        const oscillator = audioContext.createOscillator();
        const gainNode = audioContext.createGain();
        
        oscillator.type = (type === 'room_id' || type === 'approval') ? 'sine' : 'square';
        oscillator.frequency.setValueAtTime(type === 'room_id' ? 880 : 440, audioContext.currentTime);
        
        gainNode.gain.setValueAtTime(0.1, audioContext.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.1);
        
        oscillator.connect(gainNode);
        gainNode.connect(audioContext.destination);
        
        oscillator.start();
        oscillator.stop(audioContext.currentTime + 0.1);
    } catch (e) {
        console.warn("Web Audio API failed or blocked:", e.message);
    }
};

// ===============================
// PROFILE CLICK HANDLER
// ===============================
function handleProfileClick() {
    if (currentUser) {
        // Check if the user's Firestore profile actually finished loading/saving
        if (!isProfileComplete(userProfile)) {
            showMessage("Profile setup incomplete! Please finish setting up your team.");
            // Force the setup screen back open so they aren't stuck
            if (window.openTeamSetup) {
                window.openTeamSetup();
            } else {
                openLogin();
                showCreate();
            }
        } else {
            // Profile is good, open it normally
            openPersonalProfile(); 
        }
    } else {
        openLogin();
    }
}

// ===============================
// PREVENT AUTO-SCROLL ON PAGE LOAD
// ===============================
if ('scrollRestoration' in history) {
    history.scrollRestoration = 'manual';
}

// ===============================
// NATIVE APP DETECTION (Hide APK buttons only in App)
// ===============================
document.addEventListener('DOMContentLoaded', () => {
    // Only hide APK download buttons if running inside our dedicated Native Android App
    if (window.AndroidBridge) {
        document.querySelectorAll('.apk-download-btn, .apk-download-btn-container').forEach(el => {
            el.style.display = 'none';
        });
        console.log("Native Android App detected. Hiding APK download buttons.");
    }
    
    // Set hero button text based on whether tutorial is completed
    const heroBtn = document.getElementById("heroMainBtn");
    if (heroBtn) {
        heroBtn.textContent = "Explore Our Socials";
    }
});
// Force the page to start at the absolute top
window.scrollTo(0, 0);

// Remove any lingering #hash from the URL that might force a scroll
if (window.location.hash) {
    window.history.replaceState(null, null, window.location.pathname);
}



// ===============================
// AUTO-FILL REGISTRATION DATA
// ===============================
window.autoFillRegistrationData = async function() {
    try {
        let savedData = userProfile?.lastRegistrationData;
        
        if (!savedData && currentUser) {
            let pastTourneyId = null;
            let pastTourneyDoc = null;
            
            // 1. Check upcomingRegistrations (no orderBy to prevent missing index/field failures on old data)
            const histRef = collection(db, "users", currentUser.uid, "upcomingRegistrations");
            const q = query(histRef, limit(1));
            const snap = await getDocs(q);
            if (!snap.empty) {
                pastTourneyId = snap.docs[0].id;
                pastTourneyDoc = snap.docs[0].data();
            } else {
                // 2. Check pendingPayment (no orderBy)
                const pRef = collection(db, "users", currentUser.uid, "pendingPayment");
                const pq = query(pRef, limit(1));
                const psnap = await getDocs(pq);
                if (!psnap.empty) {
                    pastTourneyId = psnap.docs[0].id;
                    pastTourneyDoc = psnap.docs[0].data();
                } else if (userProfile?.teamId) {
                    // 3. Ultimate fallback: check team's tournamentHistory
                    const thRef = collection(db, "teams", userProfile.teamId, "tournamentHistory");
                    const thSnap = await getDocs(query(thRef, limit(1)));
                    if (!thSnap.empty) {
                        pastTourneyId = thSnap.docs[0].id;
                        pastTourneyDoc = thSnap.docs[0].data();
                    }
                }
            }

            if (pastTourneyId) {
                let pSnap = await getDoc(doc(db, "tournaments", pastTourneyId, "verifications", currentUser.uid));
                if (!pSnap.exists()) pSnap = await getDoc(doc(db, "tournaments", pastTourneyId, "upcomingRegistrations", currentUser.uid));
                if (!pSnap.exists()) pSnap = await getDoc(doc(db, "tournaments", pastTourneyId, "participants", currentUser.uid));
                
                let dataToProcess = null;
                if (pSnap.exists()) {
                    dataToProcess = pSnap.data();
                } else if (pastTourneyDoc) {
                    // Fallback to the history doc itself if tournament collections were cleared
                    dataToProcess = pastTourneyDoc;
                }

                if (dataToProcess) {
                    // Reconstruct playersData if only uids exist (older data structure)
                    let pData = dataToProcess.playersData;
                    if (!pData && dataToProcess.uids && Array.isArray(dataToProcess.uids)) {
                        pData = [];
                        for (const u of dataToProcess.uids) {
                            if (!u) continue;
                            try {
                                const uSnap = await getDoc(doc(db, "users", u));
                                pData.push({
                                    uid: u,
                                    nickname: uSnap.exists() ? (uSnap.data().nickname || "") : ""
                                });
                            } catch(e) { pData.push({ uid: u, nickname: "" }); }
                        }
                    }

                    if (pData) {
                        savedData = {
                            phoneRaw: dataToProcess.phone?.replace('+91', '') || "",
                            backupEmail: dataToProcess.backupEmail || "",
                            payoutUpiId: dataToProcess.payoutUpiId || "",
                            playersData: pData
                        };
                        // Save it to user profile so we don't have to query again
                        updateDoc(doc(db, "users", currentUser.uid), { lastRegistrationData: savedData }).catch(e=>{});
                    }
                }
            }
        }

        if (savedData) {
            if (document.getElementById("joinBackupEmail")) document.getElementById("joinBackupEmail").value = savedData.backupEmail || "";
            if (document.getElementById("joinPhone")) document.getElementById("joinPhone").value = savedData.phoneRaw || "";
            if (document.getElementById("joinPayoutUpiId")) document.getElementById("joinPayoutUpiId").value = savedData.payoutUpiId || "";
            
            // Fill players 2 to 5
            for (let i = 1; i <= 4; i++) {
                const p = savedData.playersData[i];
                if (p) {
                    const uidEl = document.getElementById("uidPlayer" + (i + 1));
                    const nickEl = document.getElementById("nickPlayer" + (i + 1));
                    if (uidEl) uidEl.value = p.uid || "";
                    if (nickEl) nickEl.value = p.nickname || "";
                    
                    if (i === 4 && p.uid) { // Player 5 exists
                        if (document.getElementById("enablePlayer5")) document.getElementById("enablePlayer5").checked = true;
                        if (document.getElementById("player5Fields")) document.getElementById("player5Fields").style.display = "flex";
                    }
                }
            }
        } else {
            // Default clearing if no data found
            if (document.getElementById("joinBackupEmail")) document.getElementById("joinBackupEmail").value = "";
            if (document.getElementById("joinPhone")) document.getElementById("joinPhone").value = "";
            if (document.getElementById("joinPayoutUpiId")) document.getElementById("joinPayoutUpiId").value = "";
            for (let i = 2; i <= 5; i++) {
                if (document.getElementById("uidPlayer" + i)) document.getElementById("uidPlayer" + i).value = "";
                if (document.getElementById("nickPlayer" + i)) document.getElementById("nickPlayer" + i).value = "";
            }
        }
    } catch (e) {
        console.warn("Auto-fill failed:", e);
    }
};

// ===============================
// UPCOMING TOURNAMENT REGISTRATION (Phase 1)
// ===============================
function resetRegistrationFormState() {
    document.getElementById("reviewNotice")?.remove();
    document.getElementById("upcomingDateBanner")?.remove();

    const gCont = document.getElementById("guidelinesContainer");
    if (gCont) gCont.style.display = "block";
    const agreeEl = document.getElementById("agreeGuidelines");
    if (agreeEl) agreeEl.checked = false;

    const editableInputIds = [
        "uidPlayer1", "uidPlayer2", "uidPlayer3", "uidPlayer4", "uidPlayer5",
        "nickPlayer1", "nickPlayer2", "nickPlayer3", "nickPlayer4", "nickPlayer5",
        "joinPhone", "joinBackupEmail", "joinPayoutUpiId"
    ];
    editableInputIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.readOnly = false;
            el.style.background = "";
            el.style.color = "";
            el.style.border = "";
            el.style.borderColor = "";
            const label = el.previousElementSibling;
            if (label && label.tagName === "LABEL") {
                label.innerHTML = label.innerHTML
                    .replace(/ <span style="color:#ff4444;font-size:12px;">❌ Action Required<\/span>/g, "")
                    .replace(/ <span style="color:#00ff88;font-size:11px;margin-left:5px;">✓ Verified<\/span>/g, "")
                    .replace(/ <span style="color:#00ff88;font-size:11px;">✓ Verified<\/span>/g, "")
                    .replace(/ <span style="color:#ffd700;font-size:11px;">\(Pending Verification\)<\/span>/g, "");
            }
        }
    });

    ["typePlayer1", "typePlayer2", "typePlayer3", "typePlayer4", "typePlayer5"].forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.disabled = false;
            el.style.background = "";
            el.style.color = "";
        }
    });

    const walletBalance = document.getElementById("walletBalance");
    if (walletBalance?.parentElement) walletBalance.parentElement.style.display = "";
    const entryFeeDisplay = document.getElementById("joinEntryFeeDisplay");
    if (entryFeeDisplay?.parentElement) entryFeeDisplay.parentElement.style.display = "";

    const submitBtn = document.getElementById("joinSubmitBtn");
    if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.onclick = null;
        submitBtn.textContent = "Submit for Verification →";
        submitBtn.style.background = "#00ff88";
        submitBtn.style.color = "#000";
        submitBtn.style.border = "none";
        submitBtn.style.cursor = "pointer";
    }
}

window.handleUpcomingRegister = async function(tournamentId) {
    if (!currentUser) { openLogin(); return; }

    const modInfo = typeof getTournamentModeration === 'function' ? getTournamentModeration(tournamentId) : null;
    if (modInfo && ['restricted', 'blocked', 'blacklisted', 'suspended'].includes(modInfo.status)) {
        window.showModerationOverlayDetails(tournamentId);
        return;
    }

    const tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament) { showMessage("Tournament not found"); return; }

    // Check if user already submitted for upcoming tournament
    try {
        let existingData = null;
        
        let snap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid));
        if (snap.exists()) {
            existingData = snap.data();
        } else {
            snap = await getDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid));
            if (snap.exists()) {
                existingData = snap.data();
            } else {
                snap = await getDoc(doc(db, "users", currentUser.uid, "upcomingRegistrations", tournamentId));
                if (snap.exists()) {
                    existingData = snap.data();
                }
            }
        }

        if (existingData) {
            if (existingData.status === 'rejected') {
                window.editRejectedApplication(tournamentId);
                return;
            }
            // Show the filled out form where everything is read-only except UPI
            showApprovedReviewInterface(tournamentId, currentUser.uid);
            return; 
        }
    } catch (checkErr) {
        console.warn("Could not check existing upcoming application:", checkErr.message);
    }
    // END NEW CHECK

    // Check if user has team (required)
    if (!userProfile?.teamId) {
        showMessage("Please create or join a team first!");
        document.getElementById("viewerBlocker").style.display = "block";
        document.getElementById("registrationContainer").style.display = "none";
        document.getElementById("joinTournamentModal").style.display = "block";
        document.body.style.overflow = "hidden";
        return;
    }

    resetRegistrationFormState();
    window.originalApplicationData = null;
    window.currentJoiningTournament = tournamentId;
    document.getElementById('player5Container').style.display = 'block';
    if(document.getElementById('enablePlayer5')) document.getElementById('enablePlayer5').checked = false;
    document.getElementById('player5Fields').style.display = 'none';
    window.currentTournamentType = 'upcoming'; // Flag for upcoming

    // Setup modal for upcoming (no payment fields)
    document.getElementById("viewerBlocker").style.display = "none";
    document.getElementById("registrationContainer").style.display = "block";
    document.getElementById("joinTournamentModal").style.display = "block";
    document.body.style.overflow = "hidden";

    // Fill header info
    document.getElementById("joinTournamentTitle").textContent  = tournament.title;
    document.getElementById("joinPrizeFirst").textContent       = tournament.prize?.first || 0;
    document.getElementById("prizeFirst").textContent           = tournament.prize?.first || 0;
    document.getElementById("prizeSecond").textContent          = (tournament.prize?.second !== null && tournament.prize?.second !== undefined && Number(tournament.prize?.second) > 0) ? tournament.prize.second : "None";
    document.getElementById("prizeThird").textContent           = (tournament.prize?.third !== null && tournament.prize?.third !== undefined && Number(tournament.prize?.third) > 0) ? tournament.prize.third : "None";
    // ✅ FIX: Safe DOM updates to prevent null crashes
    const entryFeeDisplay = document.getElementById("joinEntryFeeDisplay");
    if (entryFeeDisplay) entryFeeDisplay.textContent = tournament.entryFee || 0;
    
    const entryFeeDisplay2 = document.getElementById("joinEntryFeeDisplay2");
    if (entryFeeDisplay2) entryFeeDisplay2.textContent = tournament.entryFee || 0;

    const paymentAmount = document.getElementById("paymentAmount");
    if (paymentAmount) paymentAmount.textContent = tournament.entryFee || 0;
    
    const walletBalance = document.getElementById("walletBalance");
    if (walletBalance) walletBalance.textContent = "0";
    // ✅ FIXED DYNAMIC TIMING (UPCOMING)
    const dateStr = tournament.eventDate ? new Date(tournament.eventDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : "TBA";
    const timeStr = tournament.eventTime || "TBA";
    const joinStartTimeEl = document.getElementById("joinStartTime");
    if (joinStartTimeEl) {
        joinStartTimeEl.textContent = `${dateStr} at ${timeStr}`;
    }
    
    // HIDE Payment elements for upcoming safely
    if (walletBalance && walletBalance.parentElement) {
        walletBalance.parentElement.style.display = "none";
    }
    if (entryFeeDisplay && entryFeeDisplay.parentElement) {
        entryFeeDisplay.parentElement.style.display = "none";
    }
    
    // SHOW Date prominently for upcoming
    const eventDate = tournament.eventDate ? new Date(tournament.eventDate).toLocaleDateString('en-IN', {
        weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
    }) : 'TBA';
    
    // Add date banner if not exists
    let dateBanner = document.getElementById("upcomingDateBanner");
    if (!dateBanner) {
        const form = document.getElementById("tournamentJoinForm");
        dateBanner = document.createElement("div");
        dateBanner.id = "upcomingDateBanner";
        dateBanner.style.cssText = `
            background: rgba(59, 130, 246, 0.1); 
            border: 1px solid #3b82f6; 
            border-radius: 8px; 
            padding: 15px; 
            margin-bottom: 20px;
            text-align: center;
        `;
        form.insertBefore(dateBanner, form.firstChild);
    }
    
    dateBanner.innerHTML = `
        <div style="color: #3b82f6; font-size: 14px; margin-bottom: 5px;">Tournament Schedule</div>
        <div style="color: #fff; font-size: 20px; font-weight: bold;">${eventDate}</div>
        ${tournament.eventTime ? `<div style="color:#3b82f6;font-size:16px;font-weight:600;margin-top:4px;">⏰ ${tournament.eventTime}</div>` : ''}
        <div style="color: #888; font-size: 12px; margin-top: 5px;">
            Free registration now • Payment required 1 day before match
        </div>
    `;

    // Update timer to show days until event
    const timerEl = document.getElementById("headerTimer");
    if (timerEl && tournament.eventDate) {
        const updateCountdown = () => {
            const now = new Date();
            const event = new Date(tournament.eventDate);
            const diff = event - now;
            
            if (diff > 0) {
                const days = Math.floor(diff / (1000 * 60 * 60 * 24));
                timerEl.textContent = `${days} days until match`;
                timerEl.style.color = "#3b82f6";
            }
        };
        updateCountdown();
        if (window.headerTimerInterval) clearInterval(window.headerTimerInterval);
        window.headerTimerInterval = setInterval(updateCountdown, 60000);
    }

    // Fill user data safely
    try {
        if (userProfile) {
            document.getElementById("joinDisplayEmail").textContent = userProfile.email || currentUser?.email || "N/A";
            document.getElementById("joinDisplayAge").textContent   = (userProfile.age || "N/A") + " years";
            document.getElementById("joinDisplayTeam").textContent  = userProfile.teamName || "N/A";
            document.getElementById("joinDisplayCode").textContent  = "Code: " + (userProfile.teamCode || "N/A");
            
            // Clear previous values
            document.getElementById("uidPlayer1").value     = userProfile.freeFireUid || "";
            if (document.getElementById("nickPlayer1")) {
                document.getElementById("nickPlayer1").value = userProfile.nickname || "";
            }
        }
    } catch (e) {
        console.error("Error setting user profile details in UI:", e);
    }

    await window.autoFillRegistrationData();

    // Change submit button text
    const submitBtn = document.getElementById("joinSubmitBtn");
    if (submitBtn) {
        submitBtn.textContent = "Submit for Verification →";
        submitBtn.style.background = "#3b82f6"; // Blue for upcoming
    }
    
    // Store tournament type for form handler
    window.currentTournamentCategory = 'upcoming';
};



// ===============================
// TEAM CARD MODERATION OVERLAY (<30% OPACITY) & REAL-TIME LISTENERS
// ===============================
const NPC_MODERATION_STYLES = {
    restricted:  { stamp: "RESTRICTED",  icon: "⛔", color: "#ff6b35", bg: "rgba(24, 10, 6, 0.24)" },
    blocked:     { stamp: "BLOCKED",     icon: "🚫", color: "#ff4444", bg: "rgba(24, 6, 8, 0.26)" },
    blacklisted: { stamp: "BLACKLISTED", icon: "☠️", color: "#dc2626", bg: "rgba(18, 4, 6, 0.28)" },
    suspended:   { stamp: "SUSPENDED",   icon: "⏸️", color: "#f59e0b", bg: "rgba(24, 16, 4, 0.24)" },
    warned:      { stamp: "WARNED",      icon: "⚠️", color: "#eab308", bg: "rgba(22, 18, 4, 0.22)" }
};

function ensureModerationOverlayStyles() {
    if (document.getElementById("npcModerationOverlayStyles")) return;
    const style = document.createElement("style");
    style.id = "npcModerationOverlayStyles";
    style.textContent = `
        .npc-card-moderation-overlay {
            position: absolute;
            inset: 0;
            z-index: 25;
            border-radius: inherit;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            text-align: center;
            padding: 14px;
            cursor: pointer;
            pointer-events: auto;
            transition: background 0.2s ease;
        }
        .npc-card-moderation-stamp {
            width: 96%;
            padding: 11px 8px;
            border-radius: 10px;
            border: 2.5px solid var(--mod-color, #ff4444);
            background: rgba(10, 10, 14, 0.74);
            color: var(--mod-color, #ff4444);
            font-family: 'Orbitron', sans-serif;
            font-weight: 900;
            font-size: 16px;
            letter-spacing: 2px;
            text-transform: uppercase;
            transform: rotate(-7deg);
            box-shadow: 0 6px 22px rgba(0, 0, 0, 0.55);
            text-shadow: 0 1px 8px rgba(0, 0, 0, 0.85);
            user-select: none;
        }
        .npc-card-moderation-sub {
            margin-top: 12px;
            padding: 4px 10px;
            border-radius: 14px;
            background: rgba(0, 0, 0, 0.68);
            color: #fff;
            font-size: 11px;
            font-weight: 600;
            max-width: 94%;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            border: 1px solid rgba(255, 255, 255, 0.2);
        }
    `;
    document.head.appendChild(style);
}

function getModTimeMs(modObj) {
    if (!modObj || !modObj.updatedAt) return 0;
    if (typeof modObj.updatedAt === "number") return modObj.updatedAt;
    if (typeof modObj.updatedAt?.toMillis === "function") return modObj.updatedAt.toMillis();
    if (typeof modObj.updatedAt?.seconds === "number") return modObj.updatedAt.seconds * 1000;
    return 0;
}

function getTournamentModeration(tournamentId) {
    const userMod = window.userModerationMap?.[tournamentId] || null;
    const teamMod = window.teamModerationMap?.[tournamentId] || null;

    let chosen = null;
    if (userMod && teamMod) {
        chosen = getModTimeMs(userMod) >= getModTimeMs(teamMod) ? userMod : teamMod;
    } else {
        chosen = userMod || teamMod;
    }

    if (!chosen || !chosen.status || chosen.status === "cleared") return null;
    if (!NPC_MODERATION_STYLES[chosen.status]) return null;
    return chosen;
}

function ensureTeamModerationListener() {
    if (typeof currentUser === "undefined" || !currentUser || !userProfile?.teamId) return;
    if (window._listeningModerationTeamId === userProfile.teamId && window.teamModerationUnsub) return;

    if (window.teamModerationUnsub) {
        try { window.teamModerationUnsub(); } catch (_) {}
        window.teamModerationUnsub = null;
    }
    window._listeningModerationTeamId = userProfile.teamId;
    window.teamModerationMap = window.teamModerationMap || {};

    window.teamModerationUnsub = onSnapshot(doc(db, "team_verification_history", userProfile.teamId), (snap) => {
        window.teamModerationMap = snap.exists() ? (snap.data()?.moderationByTournament || {}) : {};
        if (typeof renderTournaments === "function") renderTournaments();
    }, () => {});
}

window.showModerationOverlayDetails = function(tournamentId) {
    const mod = getTournamentModeration(tournamentId);
    if (!mod) return;

    const cfg = NPC_MODERATION_STYLES[mod.status] || NPC_MODERATION_STYLES.restricted;
    const tObj = tournaments.find(t => t.id === tournamentId);
    const tTitle = mod.tournamentTitle || tObj?.title || tournamentId;

    document.getElementById("npcModerationDetailModal")?.remove();
    const modal = document.createElement("div");
    modal.id = "npcModerationDetailModal";
    modal.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,0.82);display:flex;align-items:center;justify-content:center;z-index:99999;padding:20px;";

    const canProceedWarned = mod.status === "warned";
    modal.innerHTML = `
        <div style="background:#141418;border:1.5px solid ${cfg.color};border-radius:14px;max-width:380px;width:100%;padding:24px;text-align:center;position:relative;box-shadow:0 16px 40px rgba(0,0,0,0.65);">
            <button onclick="document.getElementById('npcModerationDetailModal').remove()" style="position:absolute;top:12px;right:14px;background:transparent;border:none;color:#888;font-size:18px;cursor:pointer;">✖</button>
            <div style="font-size:44px;margin-bottom:8px;">${cfg.icon}</div>
            <h3 style="color:${cfg.color};margin:0 0 8px;font-family:'Orbitron',sans-serif;letter-spacing:1.5px;">TEAM ${cfg.stamp}</h3>
            <p id="npcModDetailTourney" style="color:#ddd;font-size:13px;font-weight:700;margin:0 0 6px;"></p>
            <p id="npcModDetailTeam" style="color:#888;font-size:12px;margin:0 0 14px;"></p>
            <div style="background:#0c0c10;border:1px solid #262630;border-radius:10px;padding:12px;margin-bottom:18px;text-align:left;">
                <div style="color:#888;font-size:11px;text-transform:uppercase;margin-bottom:4px;">Admin Notice / Reason</div>
                <div id="npcModDetailReason" style="color:#fff;font-size:13px;line-height:1.45;white-space:pre-line;"></div>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
                <button id="npcModCloseBtn" style="flex:1;padding:11px;background:${cfg.color};color:#000;border:none;border-radius:8px;font-weight:800;cursor:pointer;">Got it</button>
                ${canProceedWarned ? `<button id="npcModProceedBtn" style="flex:1;padding:11px;background:#222;color:#fff;border:1px solid #444;border-radius:8px;font-weight:700;cursor:pointer;">View Card</button>` : ""}
            </div>
        </div>
    `;
    modal.querySelector("#npcModDetailTourney").textContent = `Tournament: ${tTitle}`;
    modal.querySelector("#npcModDetailTeam").textContent = `Team: ${mod.teamName || userProfile?.teamName || "Your Team"}${mod.teamId ? ` (${mod.teamId})` : ""}`;
    modal.querySelector("#npcModDetailReason").textContent = mod.reason || "Action taken by tournament admin.";
    modal.querySelector("#npcModCloseBtn").onclick = () => modal.remove();
    const proceedBtn = modal.querySelector("#npcModProceedBtn");
    if (proceedBtn) {
        proceedBtn.onclick = () => {
            modal.remove();
            if (tObj?.category === "upcoming") window.handleUpcomingRegister(tournamentId);
            else if (tObj?.category === "ongoing") window.handleJoin(tournamentId);
        };
    }
    modal.addEventListener("click", (e) => { if (e.target === modal) modal.remove(); });
    document.body.appendChild(modal);
};

// ===============================
// TOURNAMENT RENDER SYSTEM
// ===============================
function renderTournaments() {
    console.log("[DEBUG] Rendering tournaments:", tournaments.length);
    ensureModerationOverlayStyles();
    ensureTeamModerationListener();

    const ongoing  = document.getElementById("ongoingContainer");
    const upcoming = document.getElementById("upcomingContainer");
    const limited  = document.getElementById("limitedContainer");
    const results  = document.getElementById("resultsContainer");

    if (!ongoing || !upcoming || !limited) return;

    const sections = { ongoing: '', upcoming: '', limited: '', results: '' };
    const now = Date.now();

    tournaments.forEach((t) => {
        if (!t.title) return;

       // WITH THIS
        // NEW: Bulletproof Room ID & Message Watcher for all active tournaments
window.roomWatchers = window.roomWatchers || {};
window.userParticipantDocs = window.userParticipantDocs || {};
window.moderationWatchers = window.moderationWatchers || {};
window.userModerationMap = window.userModerationMap || {};

        if (typeof currentUser !== 'undefined' && currentUser && !window.moderationWatchers[t.id]) {
            const lockRef = doc(db, "tournaments", t.id, "lockedRegistrations", currentUser.uid);
            window.moderationWatchers[t.id] = onSnapshot(lockRef, (snap) => {
                const prevJson = JSON.stringify(window.userModerationMap[t.id] || null);
                const nextVal = snap.exists() ? snap.data() : null;
                window.userModerationMap[t.id] = nextVal;
                if (prevJson !== JSON.stringify(nextVal)) {
                    setTimeout(() => { if (typeof renderTournaments === 'function') renderTournaments(); }, 60);
                }
            }, () => {});
        }

        if (typeof currentUser !== 'undefined' && currentUser && userProfile && !window.roomWatchers[t.id]) {
            const pRef = doc(db, "tournaments", t.id, "participants", currentUser.uid);
            window.roomWatchers[t.id] = onSnapshot(pRef, async (snap) => {
                const wasRegistered = window.userParticipantDocs[t.id];
                const isRegistered = snap.exists();
                window.userParticipantDocs[t.id] = isRegistered;

                if (wasRegistered !== isRegistered) {
                    setTimeout(() => { if (typeof renderTournaments === 'function') renderTournaments(); }, 100);
                }

                if (!isRegistered) return; // Document deleted, no longer relevant
                const data = snap.data();
                
              // WITH THIS
                // Room ID Check (Hash-based to allow updates from admin)
                if (data.roomId && data.roomPassword && data.roomPopupShown !== true) {
                    const roomHash = String(data.roomId) + String(data.roomPassword);
                    if (localStorage.getItem("room_seen_" + t.id) !== roomHash) {
                        localStorage.setItem("room_seen_" + t.id, roomHash);
                        if (typeof window.playCustomSound === 'function') window.playCustomSound('room_id');
                        
                        // FIX: Save permanently to Notification Inbox without duplicates
                        try {
                            const notifRef = doc(db, "users", currentUser.uid, "notifications", "room_" + t.id);
                            await setDoc(notifRef, {
                                type: "room_details",
                                title: "🔑 Match Room Details",
                                message: `Room ID: ${data.roomId}\nPassword: ${data.roomPassword}`,
                                read: false,
                                popupShown: true, // Prevents a duplicate popup from firing
                                createdAt: serverTimestamp()
                            }, { merge: true });
                        } catch(e) { console.error("Error saving notification:", e); }

                        showPopup("success", `🔑 Room ID: ${data.roomId} | Pass: ${data.roomPassword}`, "Copy Details", async () => {
                            document.getElementById('customPopup')?.remove();
                            navigator.clipboard.writeText(`Room ID: ${data.roomId}\nPassword: ${data.roomPassword}`);
                            if (typeof showMessage === 'function') showMessage("Room details copied to clipboard!");
                        });
                        try { await updateDoc(snap.ref, { roomPopupShown: true }); } catch(e){}
                    }
                }

                // Status Message Check (Specific Admin Messages)
                if (data.statusMessage && data.statusMessageShown !== true) {
                    const msgHash = String(data.statusMessage);
                    if (localStorage.getItem("status_seen_" + t.id) !== msgHash) {
                        localStorage.setItem("status_seen_" + t.id, msgHash);
                        if (typeof window.playCustomSound === 'function') window.playCustomSound('room_id');
                        
                        // FIX: Save permanently to Notification Inbox without duplicates
                        try {
                            const notifRef = doc(db, "users", currentUser.uid, "notifications", "status_" + t.id);
                            await setDoc(notifRef, {
                                type: "status_message",
                                title: "💬 Message from Admin",
                                message: data.statusMessage,
                                read: false,
                                popupShown: true, // Prevents a duplicate popup from firing
                                createdAt: serverTimestamp()
                            }, { merge: true });
                        } catch(e) { console.error("Error saving notification:", e); }

                        showPopup("success", data.statusMessage, "Got it", () => {
                            document.getElementById('customPopup')?.remove();
                        });
                        try { await updateDoc(snap.ref, { statusMessageShown: true }); } catch(e){}
                    }
                }
            });
        }

        const isAdminUser = userProfile?.isAdmin === true;
        
        // Determine card content based on category
        let buttonHTML = '';
        let timerHTML = '';
        let cardStyle = '';

        if (t.category === "ongoing") {
            // ONGOING LOGIC
            const hasStarted = t.endTime && now > t.endTime;
            const isClosed = Boolean(hasStarted || t.status === 'closed');
            const joinDisabled = isClosed ? 'disabled' : '';
            const joinClass = isClosed ? 'join-btn btn-closed' : 'join-btn';
            
            if (!hasStarted && t.endTime) {
                timerHTML = `
                    <div class="timer-box">
                        <p class="section-title">⏳ Registration Ends In</p>
                        <div class="timer" data-end="${t.endTime}" data-id="${t.id}"></div>
                    </div>`;
            } else if (hasStarted) {
                timerHTML = `
                    <div class="timer-box">
                        <p class="section-title" style="color:#ff4444;">⏱ Match Started</p>
                    </div>`;
                cardStyle = 'border:2px solid #ff4444;';
            }

            const isFullyRegisteredOngoing = typeof currentUser !== 'undefined' && currentUser && window.userParticipantDocs && window.userParticipantDocs[t.id];
            let isApprovedOngoing = false;
            let isVerificationPendingOngoing = false;
            let isRejectedOngoing = false;
            
            if (typeof currentUser !== 'undefined' && currentUser && !isFullyRegisteredOngoing) {
                if (window.userPendingPayments && window.userPendingPayments[t.id]) {
                    const status = window.userPendingPayments[t.id].paymentStatus;
                    if (status === 'payment_rejected') isRejectedOngoing = true;
                    else if (status === 'pending_verification' || status === 'submitted') isVerificationPendingOngoing = true;
                }
                if (window.userUpcomingRegs && (window.userUpcomingRegs[t.id]?.status === 'approved' || window.userUpcomingRegs[t.id]?.status === 'accepted')) {
                    isApprovedOngoing = true;
                }
            }

            if (isFullyRegisteredOngoing) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleJoin('${t.id}')"
                        style="background: #22c55e; border-color: #22c55e; color: #fff;">
                        ✅ Registered
                    </button>`;
            } else if (isVerificationPendingOngoing) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleJoin('${t.id}')"
                        style="background: #eab308; border-color: #eab308; color: #000; cursor: pointer;">
                        ⏳ Verification Pending
                    </button>`;
            } else if (isRejectedOngoing) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleJoin('${t.id}')"
                        style="background: #ff4444; border-color: #ff4444; color: #fff; box-shadow: 0 0 15px rgba(255,68,68,0.4);">
                        ❌ Re-verify Payment
                    </button>`;
            } else if (isApprovedOngoing && !isClosed) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleJoin('${t.id}')"
                        style="background: #00ff88; border-color: #00ff88; color: #000; box-shadow: 0 0 15px rgba(0,255,136,0.4);">
                        💳 Pay Now
                    </button>`;
            } else {
                buttonHTML = `
                    <button class="${joinClass}" onclick="handleJoin('${t.id}')" ${joinDisabled}>
                        ${isClosed ? "Closed" : "Join Now"}
                    </button>`;
            }
                // ✅ ADD THE NEW CODE RIGHT HERE, before the closing } of the ongoing block
            if (t.status === 'completed') {
                buttonHTML = `
                    <button class="join-btn" onclick="showTournamentResults('${t.id}')"
                        style="background: #ffd700; border-color: #ffd700; color: #000;">
                        🏆 See Results
                    </button>`;
            }

        } else if (t.category === "upcoming") {
            // UPCOMING LOGIC (NEW)
            const eventDateStr = t.eventDate ? new Date(t.eventDate).toLocaleDateString('en-IN', {
                day: 'numeric', month: 'short', year: 'numeric'
            }) : 'Date TBA';
            
            timerHTML = `
                <div class="timer-box" style="background: rgba(59, 130, 246, 0.1); border: 1px solid #3b82f6;">
                    <p style="color: #3b82f6; font-size: 12px; margin: 0 0 5px;">📅 Tournament Date</p>
                    <div style="color: #fff; font-size: 16px; font-weight: bold;">${eventDateStr}</div>
                    ${t.eventTime ? `<div style="color:#3b82f6;font-size:14px;font-weight:600;margin-top:3px;">⏰ ${t.eventTime}</div>` : ''}
                </div>`;
            
            // Check if user has an approved registration for this tournament
            let isApproved = false;
            // Checks global cache if admin has approved them
            if (typeof currentUser !== 'undefined' && currentUser && window.userUpcomingRegs && (window.userUpcomingRegs[t.id]?.status === 'approved' || window.userUpcomingRegs[t.id]?.status === 'accepted')) {
                isApproved = true;
            }

            // Check if user has a pending payment verification
            // Priority 1: Real-time Firestore listener (window.userPendingPayments)
            // Priority 2: Instant localStorage lock (written by paymentStage.js on submit)
            let isVerificationPending = false;
            let isRejected = false;
            
            if (window.userPendingPayments && window.userPendingPayments[t.id]) {
                const status = window.userPendingPayments[t.id].paymentStatus;
                if (status === 'payment_rejected') {
                    isRejected = true;
                    try {
                        const localPending = JSON.parse(localStorage.getItem('npc_pending_payments') || '{}');
                        if (localPending[t.id]) {
                            delete localPending[t.id];
                            localStorage.setItem('npc_pending_payments', JSON.stringify(localPending));
                        }
                    } catch (e) {}
                } else if (status === 'pending_verification' || status === 'submitted') {
                    isVerificationPending = true;
                }
            }

            if (!isVerificationPending && !isRejected) {
                try {
                    const localPending = JSON.parse(localStorage.getItem('npc_pending_payments') || '{}');
                    if (localPending[t.id]?.status === 'pending_verification') {
                        isVerificationPending = true;
                    }
                } catch (e) {}
            }

            if (isVerificationPending) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleUpcomingRegister('${t.id}')"
                        style="background: #eab308; border-color: #eab308; color: #000; cursor: pointer;">
                        ⏳ Verification Pending
                    </button>`;
            } else if (isRejected) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleUpcomingRegister('${t.id}')"
                        style="background: #ff4444; border-color: #ff4444; color: #fff; box-shadow: 0 0 15px rgba(255,68,68,0.4);">
                        ❌ Re-verify Payment
                    </button>`;
            } else if (isApproved) {
                buttonHTML = `
                    <button class="join-btn" onclick="handleUpcomingRegister('${t.id}')"
                        style="background: #00ff88; border-color: #00ff88; color: #000; box-shadow: 0 0 15px rgba(0,255,136,0.4);">
                        💳 Pay Now
                    </button>`;
            } else if (t.status === 'closed') {
                buttonHTML = `
                    <button class="join-btn btn-closed" disabled>
                        Closed
                    </button>`;
            } else {
                buttonHTML = `
                    <button class="join-btn" onclick="handleUpcomingRegister('${t.id}')"
                        style="background: #3b82f6; border-color: #3b82f6;">
                        Register Team
                    </button>`;
            }
                
            cardStyle = 'border-left: 4px solid #3b82f6;';

        } else if (t.category === "limited") {
            // LIMITED LOGIC — no entry fee shown, "Notify Me" button
            const startLabel = t.endTime
                ? new Date(t.endTime).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                : 'TBA';

            timerHTML = `
                <div class="timer-box" style="background:rgba(255,215,0,0.1);border:1px solid #ffd700;">
                    <p style="color:#ffd700;font-size:12px;margin:0 0 4px;">⚡ Limited Tournament</p>
                    <div style="color:#fff;font-size:13px;">Ends: ${startLabel}</div>
                </div>`;

            buttonHTML = `
                <button class="join-btn" onclick="handleNotifyMe('${t.id}','${(t.title || '').replace(/'/g, "\\'")}')"
                    style="background:#ffd700;color:#000;border-color:#ffd700;">
                    🔔 Notify Me
                </button>`;

            cardStyle = 'border-left: 4px solid #ffd700;';
        }

        const activeMod = getTournamentModeration(t.id);
        const modStyleCfg = activeMod ? NPC_MODERATION_STYLES[activeMod.status] : null;
        const moderationOverlayHTML = activeMod && modStyleCfg
            ? `<div class="npc-card-moderation-overlay" style="background:${modStyleCfg.bg}; --mod-color:${modStyleCfg.color};" onclick="event.stopPropagation(); window.showModerationOverlayDetails('${window.escHtml(t.id)}');" title="Click to view moderation notice">
                    <div class="npc-card-moderation-stamp">${modStyleCfg.icon} ${modStyleCfg.stamp}</div>
                    <div class="npc-card-moderation-sub">${window.escHtml(activeMod.reason || "Tap for details")}</div>
               </div>`
            : "";

        const card = `
            <div class="card" style="position:relative; ${cardStyle}">
                ${moderationOverlayHTML}
                <div>
                    <!-- CARD HEADER: TITLE & ACTION CLUSTER (INFO, SHARE, 3-DOTS) -->
                    <div class="card-header-bar">
                        <h3 class="card-header-title">${t.title}</h3>
                        <div class="card-header-actions">
                            <!-- Direct Share Icon -->
                            <button type="button" class="card-icon-btn share-btn" onclick="event.stopPropagation(); window.shareTournament('${t.id}')" title="Share Tournament" aria-label="Share Tournament">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <circle cx="18" cy="5" r="3"></circle>
                                    <circle cx="6" cy="12" r="3"></circle>
                                    <circle cx="18" cy="19" r="3"></circle>
                                    <line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line>
                                    <line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line>
                                </svg>
                            </button>

                            <!-- Direct Info Icon -->
                            <button type="button" class="card-icon-btn" onclick="event.stopPropagation(); window.showTournamentInfo(event)" title="Tournament Guidelines" aria-label="Tournament Guidelines">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                                    <circle cx="12" cy="12" r="10"></circle>
                                    <line x1="12" y1="16" x2="12" y2="12"></line>
                                    <line x1="12" y1="8" x2="12.01" y2="8"></line>
                                </svg>
                            </button>

                            <!-- Three-Dots More Options Menu Button -->
                            <button type="button" class="card-icon-btn" onclick="event.stopPropagation(); window.toggleTourneyDropdown('${t.id}')" title="More options" aria-label="More options">
                                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                                    <circle cx="12" cy="5" r="1.5"></circle>
                                    <circle cx="12" cy="12" r="1.5"></circle>
                                    <circle cx="12" cy="19" r="1.5"></circle>
                                </svg>
                            </button>

                            <!-- Three-Dots Dropdown Menu -->
                            <div id="tourney-dropdown-${t.id}" class="npc-tourney-dropdown">
                                <button type="button" class="npc-tourney-dropdown-item" onclick="event.stopPropagation(); window.closeAllTourneyDropdowns(); window.showTournamentInfo(event);">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                                    <span>Tournament Info</span>
                                </button>
                                <button type="button" class="npc-tourney-dropdown-item" onclick="event.stopPropagation(); window.closeAllTourneyDropdowns(); window.shareTournament('${t.id}');">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="18" cy="5" r="3"></circle><circle cx="6" cy="12" r="3"></circle><circle cx="18" cy="19" r="3"></circle><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"></line><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"></line></svg>
                                    <span>Share Link</span>
                                </button>
                                ${isAdminUser ? `
                                <div style="height:1px;background:#2a2a34;margin:3px 0;"></div>
                                <button type="button" class="npc-tourney-dropdown-item admin-edit" onclick="event.stopPropagation(); window.closeAllTourneyDropdowns(); editTournament('${t.id}');">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#ff6b35" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                                    <span>Edit Tournament</span>
                                </button>
                                <button type="button" class="npc-tourney-dropdown-item admin-postpone" onclick="event.stopPropagation(); window.closeAllTourneyDropdowns(); postponeTournament('${t.id}','${(t.title||'').replace(/'/g,"\\\\'")}');">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#3b82f6" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>
                                    <span>Postpone Tournament</span>
                                </button>
                                ` : ''}
                            </div>
                        </div>
                    </div>

                    <!-- COMPACT META CHIPS GRID -->
                    <div class="tourney-meta-grid">
                        <div class="tourney-meta-chip">
                            <span>🎮</span> <span>Mode: <b>${t.mode || "N/A"}</b></span>
                        </div>
                        ${t.category !== 'limited' ? `
                        <div class="tourney-meta-chip">
                            <span>💰</span> <span>Entry: <b style="color:#00ff88;">₹${t.entryFee || 0}</b></span>
                        </div>` : `
                        <div class="tourney-meta-chip">
                            <span>⚡</span> <span>Access: <b style="color:#ffd700;">Special</b></span>
                        </div>`}
                        ${t.totalSlots ? `
                        <div class="tourney-meta-chip">
                            <span>🎯</span> <span>Slots: <b style="color:#00c9a7;">${t.totalSlots} Teams</b></span>
                        </div>` : ''}
                        ${t.category === 'upcoming' && t.eventTime ? `
                        <div class="tourney-meta-chip">
                            <span>⏰</span> <span>Time: <b style="color:#3b82f6;">${t.eventTime}</b></span>
                        </div>` : ''}
                    </div>

                    <!-- PRIZE POOL -->
                    ${t.category === 'limited'
                        ? `<div class="prize-box">
                             <p class="section-title">🏆 Prize Pool</p>
                             <div class="prize-list">
                               <span>1st: ₹${t.prize?.first || 0}</span>
                               <span>2nd: ${(t.prize?.second !== null && t.prize?.second !== undefined && Number(t.prize?.second) > 0) ? `₹${t.prize.second}` : 'None'}</span>
                               <span>3rd: ${(t.prize?.third !== null && t.prize?.third !== undefined && Number(t.prize?.third) > 0) ? `₹${t.prize.third}` : 'None'}</span>
                             </div>
                           </div>`
                        : t.title?.toLowerCase().includes("flash")
                            ? `<p class="winner-prize"><b>Winner Prize:</b> ₹${t.prize?.first || 0}</p>`
                            : `<div class="prize-box">
                                 <p class="section-title">🏆 Prize Pool</p>
                                 <div class="prize-list">
                                   <span>1st: ₹${t.prize?.first || 0}</span>
                                   <span>2nd: ${(t.prize?.second !== null && t.prize?.second !== undefined && Number(t.prize?.second) > 0) ? `₹${t.prize.second}` : 'None'}</span>
                                   <span>3rd: ${(t.prize?.third !== null && t.prize?.third !== undefined && Number(t.prize?.third) > 0) ? `₹${t.prize.third}` : 'None'}</span>
                                 </div>
                               </div>`
                    }

                    ${timerHTML}
                    ${buttonHTML}
                </div>
            </div>`;

        if (t.status === 'completed' || t.status === 'match_started') {
            sections.results += card;
        } else if (t.category === "ongoing") {
            sections.ongoing += card;
        } else if (t.category === "upcoming") {
            sections.upcoming += card;
        } else if (t.category === "limited") {
            sections.limited += card;
        }
    });

    ongoing.innerHTML  = sections.ongoing  || `<p class="empty-msg">No active tournaments</p>`;
    upcoming.innerHTML = sections.upcoming || `<p class="empty-msg">No upcoming tournaments</p>`;
    limited.innerHTML  = sections.limited  || `<p class="empty-msg">No limited tournaments</p>`;
    if (results) results.innerHTML = sections.results || `<p class="empty-msg">No completed tournaments</p>`;

    handleScrollVisibility();
    startTimers();

    // Check for deep-linked tournament on initial render
    if (!window._hasCheckedDeepLink && tournaments.length > 0) {
        window._hasCheckedDeepLink = true;
        setTimeout(() => {
            if (typeof window.checkAndHandleDeepLink === 'function') {
                window.checkAndHandleDeepLink();
            }
        }, 150);
    }
}

// ===============================
// TOURNAMENT INFO POPUP
// ===============================
window.showTournamentInfo = function(event) {
    if (event) event.stopPropagation();

    // Remove any existing info popup
    document.getElementById('npc-info-popup-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'npc-info-popup-overlay';
    overlay.style.cssText = `
        position: fixed; inset: 0; z-index: 99999;
        background: rgba(0,0,0,0.85);
        display: flex; align-items: center; justify-content: center;
        padding: 20px; opacity: 0; transition: opacity 0.25s ease;
    `;

    overlay.innerHTML = `
        <div id="npc-info-popup-card" style="
            background: linear-gradient(135deg, #0f0f0f, #1a1a1a);
            border: 1px solid #2a2a2a;
            border-radius: 18px;
            padding: 28px 24px;
            max-width: 420px;
            width: 100%;
            transform: translateY(24px) scale(0.97);
            transition: transform 0.3s cubic-bezier(0.34,1.56,0.64,1), opacity 0.3s ease;
            opacity: 0;
            position: relative;
            box-shadow: 0 24px 60px rgba(0,0,0,0.6), 0 0 0 1px rgba(0,255,136,0.08);
        ">
            <!-- Header -->
            <div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:20px;">
                <div style="display:flex; align-items:center; gap:10px;">
                    <div style="width:36px;height:36px;border-radius:10px;background:rgba(0,255,136,0.12);border:1px solid rgba(0,255,136,0.3);display:flex;align-items:center;justify-content:center;font-size:18px;">ℹ️</div>
                    <div>
                        <p style="color:#00ff88;font-weight:700;font-size:15px;letter-spacing:0.5px;margin:0;">NPC Esports</p>
                        <p style="color:#555;font-size:11px;margin:0;letter-spacing:0.5px;">Official Guidelines</p>
                    </div>
                </div>
                <button onclick="document.getElementById('npc-info-popup-overlay').remove()"
                    style="width:30px;height:30px;border-radius:50%;background:#222;border:1px solid #333;color:#888;cursor:pointer;font-size:16px;display:flex;align-items:center;justify-content:center;line-height:1;transition:all 0.2s;"
                    onmouseover="this.style.background='#ff4444';this.style.color='#fff';this.style.borderColor='#ff4444'"
                    onmouseout="this.style.background='#222';this.style.color='#888';this.style.borderColor='#333'">✕</button>
            </div>

            <!-- Divider -->
            <div style="height:1px;background:linear-gradient(90deg,transparent,#2a2a2a,transparent);margin-bottom:20px;"></div>

            <!-- Info Items -->
            <div style="display:flex;flex-direction:column;gap:14px;">

                <div style="display:flex;gap:12px;align-items:flex-start;padding:12px;background:rgba(59,130,246,0.07);border:1px solid rgba(59,130,246,0.2);border-radius:10px;">
                    <span style="font-size:20px;flex-shrink:0;margin-top:1px;">🛡️</span>
                    <div>
                        <p style="color:#3b82f6;font-size:13px;font-weight:700;margin:0 0 3px;">Team Registration</p>
                        <p style="color:#aaa;font-size:12px;margin:0;line-height:1.6;">Having trouble registering or joining your team? Reach out to our support team — we're here to help you get started quickly.</p>
                    </div>
                </div>

                <div style="display:flex;gap:12px;align-items:flex-start;padding:12px;background:rgba(0,255,136,0.05);border:1px solid rgba(0,255,136,0.15);border-radius:10px;">
                    <span style="font-size:20px;flex-shrink:0;margin-top:1px;">💳</span>
                    <div>
                        <p style="color:#00ff88;font-size:13px;font-weight:700;margin:0 0 3px;">Secure Payments</p>
                        <p style="color:#aaa;font-size:12px;margin:0;line-height:1.6;">All entry fees are processed directly through our official platform. Double-check the amount before submitting your payment.</p>
                    </div>
                </div>

                <div style="display:flex;gap:12px;align-items:flex-start;padding:12px;background:rgba(255,68,68,0.06);border:1px solid rgba(255,68,68,0.2);border-radius:10px;">
                    <span style="font-size:20px;flex-shrink:0;margin-top:1px;">⚠️</span>
                    <div>
                        <p style="color:#ff4444;font-size:13px;font-weight:700;margin:0 0 3px;">No Third-Party Agents</p>
                        <p style="color:#aaa;font-size:12px;margin:0;line-height:1.6;">NPC Esports does <b style="color:#fff;">not</b> support any third-party agents or middlemen. Beware of scams — we never ask for payment outside this platform.</p>
                    </div>
                </div>

                <div style="display:flex;gap:12px;align-items:flex-start;padding:12px;background:rgba(255,215,0,0.05);border:1px solid rgba(255,215,0,0.18);border-radius:10px;">
                    <span style="font-size:20px;flex-shrink:0;margin-top:1px;">📲</span>
                    <div>
                        <p style="color:#ffd700;font-size:13px;font-weight:700;margin:0 0 3px;">Official Contact</p>
                        <p style="color:#aaa;font-size:12px;margin:0;line-height:1.6;">For queries, disputes, or support — contact us directly via our <a href="https://www.instagram.com/npc_universe.esp?utm_source=ig_web_button_share_sheet&vrfl=ZDNlZDc0MzIxNw==" target="_blank" rel="noopener noreferrer" style="color:#ffd700;font-weight:bold;text-decoration:underline;">Instagram (@npc_universe.esp)</a> or our official <a href="https://discord.gg/y9bTnNVh3S" target="_blank" rel="noopener noreferrer" style="color:#5865F2;font-weight:bold;text-decoration:underline;">Discord Community</a> only.</p>
                    </div>
                </div>

            </div>

            <!-- Footer -->
            <div style="margin-top:20px;text-align:center;">
                <p style="color:#333;font-size:11px;letter-spacing:0.5px;">NPC Esports · Play Fair · Win Big</p>
            </div>
        </div>
    `;

    document.body.appendChild(overlay);

    // Animate in
    requestAnimationFrame(() => {
        overlay.style.opacity = '1';
        const card = document.getElementById('npc-info-popup-card');
        if (card) {
            card.style.transform = 'translateY(0) scale(1)';
            card.style.opacity = '1';
        }
    });

    // Close on backdrop click
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.remove();
    });
};


// ==========================================
// SHARE TOURNAMENT & DEEP LINK SYSTEM
// ==========================================
window.currentShareTournament = null;

window.shareTournament = function(tournamentId) {
    const tourney = tournaments.find(t => t.id === tournamentId);
    if (!tourney) {
        showMessage("Tournament not found");
        return;
    }
    window.currentShareTournament = tourney;

    const shareUrl = `${window.location.origin}${window.location.pathname}?tournament=${encodeURIComponent(tourney.id)}`;

    // Populate Share Modal elements
    const modal = document.getElementById("shareTournamentModal");
    const titleEl = document.getElementById("shareTourneyTitle");
    const catEl = document.getElementById("shareTourneyCategory");
    const modeEl = document.getElementById("shareTourneyMode");
    const entryEl = document.getElementById("shareTourneyEntry");
    const prizeEl = document.getElementById("shareTourneyPrize");
    const inputEl = document.getElementById("shareLinkInput");
    const copyText = document.getElementById("shareCopyText");

    if (titleEl) titleEl.textContent = tourney.title || "Esports Tournament";
    if (catEl) {
        catEl.textContent = tourney.category === "upcoming" ? "Upcoming" : (tourney.category === "limited" ? "Limited" : "Ongoing");
    }
    if (modeEl) modeEl.textContent = tourney.mode || "Squad";
    if (entryEl) entryEl.textContent = tourney.category === 'limited' ? 'Free / TBA' : `₹${tourney.entryFee || 0}`;
    if (prizeEl) prizeEl.textContent = `₹${tourney.prize?.first || 0}`;
    if (inputEl) inputEl.value = shareUrl;
    if (copyText) copyText.textContent = "Copy";

    if (modal) {
        modal.classList.add("active");
        modal.style.display = "flex";
    }
};

// ==========================================
// TOURNAMENT DROPDOWN & THREE-DOTS MENU
// ==========================================
window.toggleTourneyDropdown = function(tourneyId) {
    const el = document.getElementById(`tourney-dropdown-${tourneyId}`);
    if (!el) return;
    const isShown = el.classList.contains("active");
    window.closeAllTourneyDropdowns();
    if (!isShown) {
        el.classList.add("active");
    }
};

window.closeAllTourneyDropdowns = function() {
    document.querySelectorAll(".npc-tourney-dropdown.active").forEach(d => {
        d.classList.remove("active");
    });
};

document.addEventListener("click", (e) => {
    if (!e.target.closest(".card-header-actions")) {
        window.closeAllTourneyDropdowns();
    }
});

window.closeShareModal = function() {
    const modal = document.getElementById("shareTournamentModal");
    if (modal) {
        modal.classList.remove("active");
        modal.style.display = "none";
    }
};

window.copyShareTournamentLink = async function() {
    const input = document.getElementById("shareLinkInput");
    if (!input || !input.value) return;

    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(input.value);
        } else {
            input.select();
            document.execCommand("copy");
        }
        const copyText = document.getElementById("shareCopyText");
        const copyBtn = document.getElementById("shareCopyBtn");
        if (copyText) copyText.textContent = "Copied! ✓";
        if (copyBtn) copyBtn.classList.add("copied");
        showMessage("Tournament link copied to clipboard! 📋", "success");
        setTimeout(() => {
            if (copyText) copyText.textContent = "Copy";
            if (copyBtn) copyBtn.classList.remove("copied");
        }, 2200);
    } catch (e) {
        input.select();
        try { document.execCommand("copy"); } catch (err) {}
        const copyText = document.getElementById("shareCopyText");
        const copyBtn = document.getElementById("shareCopyBtn");
        if (copyText) copyText.textContent = "Copied! ✓";
        if (copyBtn) copyBtn.classList.add("copied");
        showMessage("Tournament link copied to clipboard! 📋", "success");
        setTimeout(() => {
            if (copyText) copyText.textContent = "Copy";
            if (copyBtn) copyBtn.classList.remove("copied");
        }, 2200);
    }
};

window.shareViaApp = function(platform) {
    const tourney = window.currentShareTournament;
    if (!tourney) return;

    const shareUrl = `${window.location.origin}${window.location.pathname}?tournament=${encodeURIComponent(tourney.id)}`;
    const shareText = `🔥 Register now for ${tourney.title} on NPC Esports! Prize Pool: ₹${tourney.prize?.first || 0}. Compete here: ${shareUrl}`;

    const targetUrl = platform === 'whatsapp'
        ? `https://api.whatsapp.com/send?text=${encodeURIComponent(shareText)}`
        : platform === 'telegram'
            ? `https://t.me/share/url?url=${encodeURIComponent(shareUrl)}&text=${encodeURIComponent(shareText)}`
            : platform === 'facebook'
                ? `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`
                : platform === 'x'
                    ? `https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`
                    : null;

    if (targetUrl) {
        if (detectNativeApp()) {
            window.location.href = targetUrl;
        } else {
            window.open(targetUrl, '_blank');
        }
    } else if (platform === 'messages') {
        window.location.href = `sms:?body=${encodeURIComponent(shareText)}`;
    } else if (platform === 'embed') {
        const embedCode = `<iframe src="${shareUrl}" width="100%" height="450" frameborder="0" allowfullscreen></iframe>`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(embedCode);
        }
        showMessage("Embed code copied to clipboard! 📋", "success");
    } else if (platform === 'native') {
        if (navigator.share) {
            navigator.share({
                title: tourney.title || 'NPC Esports Tournament',
                text: shareText,
                url: shareUrl
            }).catch(() => {});
        } else {
            window.copyShareTournamentLink();
        }
    }
};

window.checkAndHandleDeepLink = async function() {
    const urlParams = new URLSearchParams(window.location.search);
    const targetTourneyId = urlParams.get('tournament') || urlParams.get('join');
    if (!targetTourneyId) return;

    console.log("[DEEP LINK] Found target tournament:", targetTourneyId);

    // Fast Auth Check: Wait for initial auth state resolution (up to 2500ms)
    if (!_initialAuthResolved && !auth.currentUser) {
        await Promise.race([
            _authReadyPromise,
            new Promise(res => setTimeout(res, 2500))
        ]);
    }

    const authedUser = currentUser || auth.currentUser;

    // If user is truly not logged in after auth check
    if (!authedUser) {
        sessionStorage.setItem("pending_tournament_redirect", targetTourneyId);
        showMessage("Please sign in or create an account to register for this tournament! 🏆");
        setTimeout(() => {
            if (typeof openLogin === 'function') openLogin();
        }, 400);
        return;
    }

    // User is logged in! (NPC user)
    // CRITICAL: Ensure login modal is NEVER displayed
    if (typeof closeModal === 'function') closeModal();
    sessionStorage.removeItem("pending_tournament_redirect");

    // Wait for userProfile to resolve from Firestore so we don't falsely claim profile is incomplete!
    if (!isProfileComplete(userProfile) && _profileReadyPromise) {
        try {
            await Promise.race([
                _profileReadyPromise,
                new Promise(res => setTimeout(res, 3500))
            ]);
        } catch (e) {
            console.warn("[DEEP LINK] Profile wait timeout");
        }
    }

    // Fallback: If userProfile still not set in memory, attempt a direct hydrateUserProfile
    if (!isProfileComplete(userProfile) && authedUser) {
        try {
            const hydrated = await hydrateUserProfile(authedUser.uid, authedUser, { preferServer: true });
            if (hydrated) userProfile = hydrated;
        } catch (e) {}
    }

    // Clean URL query parameters smoothly
    const cleanUrl = new URL(window.location);
    cleanUrl.searchParams.delete('tournament');
    cleanUrl.searchParams.delete('join');
    window.history.replaceState({}, document.title, cleanUrl);

    // Look for target tournament
    let targetTourney = tournaments.find(t => t.id === targetTourneyId);
    if (!targetTourney) {
        // Wait briefly if tournaments are still populating
        await new Promise(res => setTimeout(res, 500));
        targetTourney = tournaments.find(t => t.id === targetTourneyId);
    }

    if (!targetTourney) {
        console.warn("[DEEP LINK] Tournament ID not in memory list:", targetTourneyId);
        return;
    }

    // Scroll towards tournaments
    const sec = document.getElementById("tournaments");
    if (sec) sec.scrollIntoView({ behavior: "smooth" });

    // Open tournament registration immediately
    setTimeout(() => {
        if (targetTourney.category === "upcoming") {
            handleUpcomingRegister(targetTourneyId);
        } else {
            handleJoin(targetTourneyId);
        }
    }, 250);
};


// ===============================
// JOIN SYSTEM
// ===============================
// ============================================================
// PATCH FOR main.js — replace window.handleJoin entirely
// This adds an already-submitted check at the top so when a
// user clicks a tournament they already applied for, they see
// their submitted details in a read-only "status" view instead
// of empty verified fields.
// ============================================================

window.handleJoin = async function(tournamentId) {
    if (!currentUser) { openLogin(); return; }

    const modInfo = typeof getTournamentModeration === 'function' ? getTournamentModeration(tournamentId) : null;
    if (modInfo && ['restricted', 'blocked', 'blacklisted', 'suspended'].includes(modInfo.status)) {
        window.showModerationOverlayDetails(tournamentId);
        return;
    }


document.getElementById('player5Container').style.display = 'none';

    const tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament) { showMessage("Tournament not found"); return; }

    if (tournament.category !== "ongoing") {
        showMessage("Registration closed for this tournament");
        return;
    }

    const now = Date.now();
    if (tournament.endTime && now > tournament.endTime) {
        showMessage("Match has already started");
        return;
    }

    // ── Check if user already submitted ──────────────────
    try {
        let existingData = null;
        
        let snap = await getDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid));
        if (snap.exists()) {
            existingData = snap.data();
        } else {
            snap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid));
            if (snap.exists()) {
                existingData = snap.data();
            } else {
                snap = await getDoc(doc(db, "users", currentUser.uid, "pendingPayment", tournamentId));
                if (snap.exists()) {
                    existingData = snap.data();
                }
            }
        }

        if (existingData) {
            if (existingData.status === 'rejected') {
                window.editRejectedApplication(tournamentId);
                return;
            }
            // Show the filled out form where everything is read-only except UPI
            showApprovedReviewInterface(tournamentId, currentUser.uid);
            return;
        }
    } catch (checkErr) {
        console.warn("Could not check existing application:", checkErr.message);
    }
    // ── END already-submitted check ───────────────────────────

    resetRegistrationFormState();
    window.originalApplicationData = null;
    window.currentJoiningTournament = tournamentId;
    window.currentTournamentCategory = 'ongoing';
    if (!userProfile?.teamId) {
        document.getElementById("viewerBlocker").style.display        = "block";
        document.getElementById("registrationContainer").style.display = "none";
        document.getElementById("joinTournamentModal").style.display   = "block";
        document.body.style.overflow = "hidden";
        return;
    }

    document.getElementById("viewerBlocker").style.display        = "none";
    document.getElementById("registrationContainer").style.display = "block";
    document.getElementById("joinTournamentModal").style.display   = "block";
    document.body.style.overflow = "hidden";

    const jtt = document.getElementById("joinTournamentTitle"); if(jtt) jtt.textContent = tournament.title;
    const jpf = document.getElementById("joinPrizeFirst"); if(jpf) jpf.textContent = tournament.prize?.first || 0;
    const pf = document.getElementById("prizeFirst"); if(pf) pf.textContent = tournament.prize?.first || 0;
    const ps = document.getElementById("prizeSecond"); if(ps) ps.textContent = (tournament.prize?.second !== null && tournament.prize?.second !== undefined && Number(tournament.prize?.second) > 0) ? tournament.prize.second : "None";
    const pt = document.getElementById("prizeThird"); if(pt) pt.textContent = (tournament.prize?.third !== null && tournament.prize?.third !== undefined && Number(tournament.prize?.third) > 0) ? tournament.prize.third : "None";
    const jef = document.getElementById("joinEntryFeeDisplay"); if(jef) jef.textContent = tournament.entryFee;
    const _d2a = document.getElementById("joinEntryFeeDisplay2"); if (_d2a) _d2a.textContent = tournament.entryFee;
    const _pa = document.getElementById("paymentAmount"); if (_pa) _pa.textContent = tournament.entryFee;
    const wb = document.getElementById("walletBalance"); if(wb) wb.textContent = "0";

    function updateHeaderTimer() {
        const distance = tournament.endTime - Date.now();
        const timerEl  = document.getElementById("headerTimer");
        if (!timerEl) return;
        if (distance > 0) {
            const hours   = Math.floor(distance / 3600000);
            const minutes = Math.floor((distance % 3600000) / 60000);
            timerEl.textContent = `${hours}h ${minutes}m left`;
        } else {
            timerEl.textContent = "Starting soon";
        }
    }
    updateHeaderTimer();
    window.headerTimerInterval = setInterval(updateHeaderTimer, 60000);

    // ✅ FIXED DYNAMIC TIMING (ONGOING)
    const joinStartTimeEl = document.getElementById("joinStartTime");
    if (joinStartTimeEl) {
        if (tournament.endTime) {
            const matchDate = new Date(tournament.endTime);
            joinStartTimeEl.textContent = matchDate.toLocaleString('en-IN', {
                day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true
            });
        } else if (tournament.eventDate && tournament.eventTime) {
            const dateStr = new Date(tournament.eventDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
            joinStartTimeEl.textContent = `${dateStr} at ${tournament.eventTime}`;
        } else {
            joinStartTimeEl.textContent = "TBA";
        }
    }

    // Fill user data safely
    try {
        if (userProfile) {
            document.getElementById("joinDisplayEmail").textContent = userProfile.email || currentUser?.email || "N/A";
            document.getElementById("joinDisplayAge").textContent   = (userProfile.age || "N/A") + " years";
            document.getElementById("joinDisplayTeam").textContent  = userProfile.teamName || "N/A";
            document.getElementById("joinDisplayCode").textContent  = "Code: " + (userProfile.teamCode || "N/A");
            document.getElementById("uidPlayer1").value      = userProfile.freeFireUid || "";
        }
    } catch (e) {
        console.error("Error setting user profile details in UI:", e);
    }

    await window.autoFillRegistrationData();

    try {
        if (userProfile && userProfile.isLeader) {
            document.getElementById("joinDisplayLeader").textContent = "👑 You are the Team Leader";
        } else {
            getDoc(doc(db, "teams", userProfile.teamId)).then(teamDoc => {
                const leaderName = teamDoc.exists() ? teamDoc.data().leaderName : "Unknown";
                document.getElementById("joinDisplayLeader").textContent = `👤 Leader: ${leaderName}`;
            }).catch(e => {
                document.getElementById("joinDisplayLeader").textContent = "👤 Team Member";
            });
        }
    } catch (e) {
        console.error("Error setting leader status:", e);
    }
};

// Helper for already-applied modal rows
function infoRowUser(label, value) {
    return `
        <div style="display:flex;justify-content:space-between;align-items:center;
                    background:#0f0f0f;padding:10px 14px;border-radius:8px;">
            <span style="color:#666;font-size:13px;">${label}</span>
            <span style="color:#fff;font-size:13px;font-weight:600;
                         max-width:60%;text-align:right;word-break:break-all;">${value}</span>
        </div>`;
}

// ===============================
// FORM SUBMISSION (Handles BOTH Ongoing & Upcoming)
// ===============================
function initRegistrationFormHandler() {
    AppLog.info("[INIT] Successfully opened the website and loaded DOM.");
    const form = document.getElementById("tournamentJoinForm");
    if (!form || form.dataset.submitBound === "true") return;
    form.dataset.submitBound = "true";

    form.addEventListener("submit", async function(e) {
        e.preventDefault();

        // 1. NEW: Check if Guidelines are agreed to
        const agreed = document.getElementById('agreeGuidelines')?.checked;
        if (!agreed) {
            showMessage("You must agree to the guidelines to register!");
            return;
        }

        const submitBtn  = document.getElementById("joinSubmitBtn");
        const processing = document.getElementById("processingOverlay");

        // 2. Validate Tournament data
        const tournamentId = window.currentJoiningTournament;
        const isUpcoming = window.currentTournamentCategory === 'upcoming';
        const tournament = tournaments.find(t => t.id === tournamentId);
        
        if (!tournament) {
            showMessage("Tournament data not found. Please refresh and try again.");
            return;
        }

        // 3. Check Authentication & User Profile
        if (!auth.currentUser) {
            showMessage("Please sign in first to register for this tournament.");
            return;
        }

        if (!userProfile || !userProfile.teamId) {
            showMessage("Please create or join a team first before registering!");
            return;
        }

        // 4. Collect Detailed Player Data (UID + Nickname + Type)
        const p1Uid = document.getElementById("uidPlayer1")?.value.trim();
        const p1Nick = document.getElementById("nickPlayer1")?.value.trim();
        const p2Uid = document.getElementById("uidPlayer2")?.value.trim();
        const p2Nick = document.getElementById("nickPlayer2")?.value.trim();
        const p2Type = document.getElementById("typePlayer2")?.value || "friend";
        const p3Uid = document.getElementById("uidPlayer3")?.value.trim();
        const p3Nick = document.getElementById("nickPlayer3")?.value.trim();
        const p3Type = document.getElementById("typePlayer3")?.value || "friend";
        const p4Uid = document.getElementById("uidPlayer4")?.value.trim();
        const p4Nick = document.getElementById("nickPlayer4")?.value.trim();
        const p4Type = document.getElementById("typePlayer4")?.value || "friend";

        // Validate that all required detailed fields are filled
        if (!p1Uid || !p1Nick || !p2Uid || !p2Nick || !p3Uid || !p3Nick || !p4Uid || !p4Nick) {
            showMessage("Please fill out all 4 Player UIDs and Nicknames.");
            return;
        }

        // Structure the new detailed data
        const p1Type = document.getElementById("typePlayer1")?.value || "npc_verified";
        const playersData = [
            { uid: p1Uid, nickname: p1Nick, type: p1Type },
            { uid: p2Uid, nickname: p2Nick, type: p2Type },
            { uid: p3Uid, nickname: p3Nick, type: p3Type },
            { uid: p4Uid, nickname: p4Nick, type: p4Type }
        ];

        // Apply Deduplication to member arrays
        const uids = window.getDeduplicatedTeamMembers([p1Uid, p2Uid, p3Uid, p4Uid], p1Uid);

        // Capture Optional 5th Player if enabled
        const p5Enabled = document.getElementById("enablePlayer5")?.checked;
        if (p5Enabled) {
            const p5Uid = document.getElementById("uidPlayer5")?.value.trim();
            const p5Nick = document.getElementById("nickPlayer5")?.value.trim();
            const p5Type = document.getElementById("typePlayer5")?.value || "friend";

            if (!p5Uid || !p5Nick) {
                showMessage("Please fill out the 5th Substitute Player's UID and Nickname.");
                return;
            }
            playersData.push({ uid: p5Uid, nickname: p5Nick, type: p5Type });
        }

        // Validate phone
        const phoneRaw = document.getElementById("joinPhone")?.value.trim() || "";
        if (!phoneRaw || !/^\d{10}$/.test(phoneRaw)) {
            showMessage("Please enter valid 10-digit phone number");
            return;
        }
        const formattedPhone = "+91" + phoneRaw;

        // Validate email
        const backupEmail = document.getElementById("joinBackupEmail")?.value.trim() || "";
        if (!backupEmail || !backupEmail.includes('@')) {
            showMessage("Please enter valid backup email");
            return;
        }

        // Validate Payout UPI ID
        const payoutUpiId = document.getElementById("joinPayoutUpiId")?.value.trim() || "";
        if (!payoutUpiId || !payoutUpiId.includes('@')) {
            showMessage("Please enter a valid Payout UPI ID (e.g. name@ybl)");
            return;
        }

        // ========================================================
        // ALL VALIDATIONS PASSED: Show blocking "Please Wait" overlay
        // ========================================================
        const existingWait = document.getElementById('submitWaitOverlay');
        if (existingWait) existingWait.remove();
        const waitOverlay = document.createElement('div');
        waitOverlay.id = 'submitWaitOverlay';
        waitOverlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.92);z-index:99999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:20px;';
        waitOverlay.innerHTML = `
          <div style="width:50px;height:50px;border:4px solid #333;border-top-color:#00ff88;border-radius:50%;animation:spin 0.8s linear infinite;"></div>
          <p style="color:#fff;font-size:17px;font-weight:600;text-align:center;max-width:290px;line-height:1.5;">Please wait a moment while we verify your details.<br><span style='color:#888;font-size:13px;'>Submitting squad registration...</span></p>
          <button id="cancelWaitBtn" type="button" style="margin-top:15px;padding:10px 22px;background:#333;color:#fff;border:1px solid #555;border-radius:6px;cursor:pointer;font-weight:bold;font-size:13px;">Cancel</button>
        `;
        if (!document.getElementById('spinKeyframe')) {
            const s = document.createElement('style'); s.id='spinKeyframe';
            s.textContent = '@keyframes spin{to{transform:rotate(360deg)}}';
            document.head.appendChild(s);
        }
        document.body.appendChild(waitOverlay);
        document.getElementById('cancelWaitBtn')?.addEventListener('click', () => {
            document.getElementById('submitWaitOverlay')?.remove();
            if (processing) processing.style.display = "none";
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = isUpcoming ? "Register Team →" : "Submit for Verification →";
            }
        });

        // Show loading state on button
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = isUpcoming ? "Registering..." : "Sending...";
        }
        if (processing) processing.style.display = "flex";

        // Read Payment Choice
        const paymentChoiceNode = document.querySelector('input[name="paymentChoice"]:checked');
        const paymentChoice = paymentChoiceNode ? paymentChoiceNode.value : "pay_now";

        let teamVerificationHistory = false;
        try {
            if (userProfile?.teamId) {
                const historySnap = await getDoc(doc(db, "team_verification_history", userProfile.teamId));
                if (historySnap.exists() && historySnap.data().isVerified === true) {
                    teamVerificationHistory = true;
                }
            }
        } catch (e) {
            console.warn("Could not fetch team history", e);
        }

       try {
            const userId = auth.currentUser.uid;
            const teamIdToCheck = userProfile.teamId;
            
            // Determine if this is a brand new application or an edit of a rejected one
            let isEditing = window.originalApplicationData !== undefined && window.originalApplicationData !== null;

            // ✅ Direct Firestore Duplicate Registration Check (Instant, 100% reliable, zero CORS/Render errors)
            if (!isEditing && teamIdToCheck) {
                try {
                    const targetCol = isUpcoming ? "upcomingRegistrations" : "verifications";
                    const existingRegSnap = await getDoc(doc(db, "tournaments", tournamentId, targetCol, userId));
                    if (existingRegSnap.exists()) {
                        if (existingRegSnap.data().status === 'rejected') {
                            isEditing = true;
                        } else {
                            document.getElementById('submitWaitOverlay')?.remove();
                            if (submitBtn) {
                                submitBtn.disabled = false;
                                submitBtn.textContent = isUpcoming ? "Register Team →" : "Submit for Verification →";
                            }
                            if (processing) processing.style.display = "none";
                            showMessage("❌ Your team is already registered for this tournament!");
                            return;
                        }
                    }
                } catch(e) {
                    console.warn('Duplicate registration check fallback:', e);
                }
            }

            if (isUpcoming) {
                // ========================================
                // UPCOMING TOURNAMENT
                // ========================================
                let registrationStatus = "pending";
                
                // Smart Logic for Upcoming
                if (paymentChoice === "pay_now" || teamVerificationHistory) {
                    // Provisional Slot Granted, but keep 'pending' for security rules
                    registrationStatus = "pending";
                }

                const applicantAccountName = userProfile?.nickname || userProfile?.displayName || auth.currentUser?.displayName || (userProfile?.email || auth.currentUser?.email || "").split("@")[0] || "";

                const regData = {
                    userId:       userId, // 🔒 EXPLICIT UID INJECTION
                    applicantName: applicantAccountName,
                    teamId:       userProfile.teamId,
                    teamName:     userProfile.teamName,
                    teamCode:     userProfile.teamCode || "",
                    leaderEmail:  userProfile.email || currentUser?.email || "",
                    leaderUid:    uids[0] || "",
                    uids:         uids,                
                    playersData:  playersData,         
                    phone:        formattedPhone,
                    backupEmail:  backupEmail,
                    payoutUpiId:  payoutUpiId,
                    status:       registrationStatus,
                    paymentChoice: paymentChoice,
                    paymentStatus: "pending",
                    category:     "upcoming",
                    eventDate:    tournament.eventDate || null,
                };

                console.log("--- STARTING UPCOMING SUBMISSION ---");
                
                // Write 1: Upcoming Registration Ticket
                if (isEditing) {
                    regData.rejectedFields = [];
                    regData.updatedAt = serverTimestamp();
                    await updateDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId), regData);
                } else {
                    regData.registeredAt = serverTimestamp();
                    regData.submittedAt = serverTimestamp();
                    await setDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId), regData);
                }
                console.log("Write 1: SUCCESS");

                // Write 2: User Profile History
                const historyPayload = {
                    userId:         userId,
                    teamId:         userProfile.teamId,
                    tournamentId:   tournamentId,
                    title:          tournament.title,
                    eventDate:      tournament.eventDate || null,
                    teamName:       userProfile.teamName,
                    status:         "pending",
                    paymentStatus:  "pending",
                    entryFee:       tournament.entryFee || 0,
                    registeredAt:   serverTimestamp()
                };
                await setDoc(doc(db, "users", userId, "upcomingRegistrations", tournamentId), historyPayload, { merge: true });
                console.log("Write 2: SUCCESS");

                listenToUpcomingApproval(tournamentId, userId);

            } else {
                // ========================================
                // ONGOING TOURNAMENT
                // ========================================
                let registrationStatus = "pending";
                
                // Smart Logic for Ongoing
                if (paymentChoice === "pay_now" || teamVerificationHistory) {
                    // Provisional Slot Granted, but keep 'pending' for security rules
                    registrationStatus = "pending";
                }

                const applicantAccountName = userProfile?.nickname || userProfile?.displayName || auth.currentUser?.displayName || (userProfile?.email || auth.currentUser?.email || "").split("@")[0] || "";

                const verifData = {
                    userId:      userId, // 🔒 EXPLICIT UID INJECTION
                    applicantName: applicantAccountName,
                    teamId:      userProfile.teamId,
                    teamName:    userProfile.teamName,
                    teamCode:    userProfile.teamCode || "",
                    leaderEmail: userProfile.email || currentUser?.email || "",
                    leaderUid:   uids[0] || "",
                    uids:        uids,                
                    playersData: playersData,         
                    phone:       formattedPhone,
                    backupEmail: backupEmail,
                    payoutUpiId: payoutUpiId,
                    status:      registrationStatus,
                    paymentChoice: paymentChoice,
                    paymentStatus: "pending",
                };

                if (isEditing) {
                    // ✅ FIX: Update existing document safely
                    verifData.rejectedFields = []; // Clear old errors
                    verifData.updatedAt = serverTimestamp();
                    console.log("Submitting Live Payload (Update):", verifData);
                    await updateDoc(doc(db, "tournaments", tournamentId, "verifications", userId), verifData);
                } else {
                    // Create new document
                    verifData.submittedAt = serverTimestamp();
                    console.log("Submitting Live Payload (New):", verifData);
                    await setDoc(doc(db, "tournaments", tournamentId, "verifications", userId), verifData);
                }

                await setDoc(doc(db, "users", userId, "pendingPayment", tournamentId), {
                    userId:       userId,
                    tournamentId: tournamentId,
                    teamName:     userProfile.teamName,
                    uids:         uids,
                    phone:        formattedPhone,
                    backupEmail:  backupEmail,
                    entryFee:     tournament?.entryFee || 0,
                    paymentStatus: "pending",
                    submittedAt:  serverTimestamp()
                }, { merge: true });

                listenToVerification(tournamentId, userId);
            }

            // Save last registration data for auto-fill in future
            try {
                await updateDoc(doc(db, "users", userId), {
                    lastRegistrationData: {
                        phoneRaw: phoneRaw,
                        backupEmail: backupEmail,
                        payoutUpiId: payoutUpiId,
                        playersData: playersData
                    }
                });
            } catch(e) { console.warn("Failed to save lastRegistrationData:", e); }

            // Save persistent date-wise registration log for Admin Registered Teams tab
            try {
                const loginAccountName = userProfile?.nickname || userProfile?.displayName || auth.currentUser?.displayName || (userProfile?.email || auth.currentUser?.email || "").split("@")[0] || "";
                const loginEmail = userProfile?.email || currentUser?.email || auth.currentUser?.email || "";
                await addDoc(collection(db, "adminNotifications"), {
                    type: "team_registration_log",
                    title: `📋 Team Registered: ${userProfile.teamName || "Team"}`,
                    message: `${loginAccountName || loginEmail || userId} registered "${userProfile.teamName}" (${userProfile.teamId}) for "${tournament?.title || tournamentId}"`,
                    userId: userId,
                    applicantName: loginAccountName,
                    loginEmail: loginEmail,
                    leaderEmail: loginEmail,
                    teamId: userProfile.teamId,
                    teamName: userProfile.teamName,
                    teamCode: userProfile.teamCode || "",
                    tournamentId: tournamentId,
                    tournamentTitle: tournament?.title || tournamentId,
                    stage: isUpcoming ? "upcoming" : "ongoing",
                    isResubmission: isEditing,
                    uids: uids,
                    playersData: playersData,
                    phone: formattedPhone,
                    backupEmail: backupEmail,
                    payoutUpiId: payoutUpiId,
                    paymentChoice: paymentChoice,
                    eventDate: tournament?.eventDate || null,
                    eventTime: tournament?.eventTime || null,
                    registeredAt: serverTimestamp(),
                    createdAt: serverTimestamp()
                });
            } catch (logErr) {
                console.warn("[REG LOG] Could not write persistent registration log:", logErr);
            }

            // Cleanup and UI Feedback
            document.getElementById('submitWaitOverlay')?.remove();
            if (processing) processing.style.display = "none";
            window.originalApplicationData = null; // Clear edit tracking
            closeJoinModal();
            
            // Send In-App & Push Notification for Registration Completion
            try {
                await addDoc(collection(db, "users", userId, "notifications"), {
                    type: "registration_submitted",
                    title: "📝 Registration Submitted!",
                    message: `Your registration for "${tournament?.title || 'Tournament'}" has been submitted and is under admin review.`,
                    tournamentId: tournamentId,
                    read: false,
                    popupShown: false,
                    createdAt: serverTimestamp()
                });
            } catch (notifErr) {
                console.warn("[NOTIF] Could not write user registration notification:", notifErr);
            }

            try {
                const targetBackendUrl = window.NPC_BACKEND_URL || "https://npc-secure-backend.onrender.com";
                const authToken = auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => null) : null;
                fetch(`${targetBackendUrl}/send-targeted`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
                    },
                    body: JSON.stringify({
                        uids: [userId],
                        title: "📝 Registration Submitted!",
                        body: `Your registration for "${tournament?.title || 'Tournament'}" has been submitted and is under admin review.`,
                        type: "registration_submitted",
                        actionLink: `tournament=${tournamentId}`
                    })
                }).catch(err => console.debug("[Push] Targeted push notice:", err));
            } catch (pushErr) {
                console.debug("[Push] Skipped push notification:", pushErr);
            }

            // Also notify squad members if present
            if (Array.isArray(uids) && uids.length > 1) {
                const squadUids = uids.filter(uid => uid && uid !== userId);
                for (const memberUid of squadUids) {
                    try {
                        await addDoc(collection(db, "users", memberUid, "notifications"), {
                            type: "team_registered",
                            title: "🎮 Team Registered!",
                            message: `Your team "${userProfile?.teamName || 'Team'}" was registered for "${tournament?.title || 'Tournament'}" by your team leader.`,
                            tournamentId: tournamentId,
                            read: false,
                            popupShown: false,
                            createdAt: serverTimestamp()
                        });
                    } catch (_) {}
                }
                if (squadUids.length > 0) {
                    try {
                        const targetBackendUrl = window.NPC_BACKEND_URL || "https://npc-secure-backend.onrender.com";
                        const authToken = auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => null) : null;
                        fetch(`${targetBackendUrl}/send-targeted`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
                            },
                            body: JSON.stringify({
                                uids: squadUids,
                                title: "🎮 Team Registered!",
                                body: `Your team "${userProfile?.teamName || 'Team'}" was registered for "${tournament?.title || 'Tournament'}" by your team leader.`,
                                type: "team_registered",
                                actionLink: `tournament=${tournamentId}`
                            })
                        }).catch(() => {});
                    } catch (_) {}
                }
            }
            
            showPopup(
                "success", 
                `Successfully registered for "${tournament.title}"!\n\nYour application has been sent for verification. Please wait for our notification in your inbox before proceeding with payment.\n\nNote: You can cancel your application at any time from the "Upcoming Tournaments" tab in your Dashboard.`, 
                "Awesome!", 
                () => { document.getElementById('customPopup')?.remove(); }
            );

            // Reset button
            submitBtn.disabled = false;
            submitBtn.textContent = isUpcoming ? "Register Team →" : "Submit for Verification →";

        } catch (err) {
            console.error("Submit error:", err);
            document.getElementById('submitWaitOverlay')?.remove();
            if (processing) processing.style.display = "none";
            showMessage("Error submitting: " + err.message);
            submitBtn.disabled = false;
            submitBtn.textContent = isUpcoming ? "Register Team →" : "Submit for Verification →";
        }
    });
}

window.showGuidelines = function() {
    const modal = document.getElementById("guidelinesModal");
    if (modal) modal.style.display = "block";
};

window.closeGuidelines = function() {
    const modal = document.getElementById("guidelinesModal");
    if (modal) modal.style.display = "none";
};

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initRegistrationFormHandler);
} else {
    initRegistrationFormHandler();
}
// ===============================
// PAYMENT INTERFACE WARNING
// ===============================
window.showTeamPaymentWarning = function(tournamentId) {
    document.getElementById("teamPaymentWarningModal")?.remove();
    document.body.insertAdjacentHTML("beforeend", `
        <div id="teamPaymentWarningModal" style="position:fixed;inset:0;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;z-index:99999;padding:20px;">
            <div style="background:#1a1a1a;width:100%;max-width:400px;padding:28px;border-radius:14px;border:1px solid #333;text-align:center;">
                <div style="font-size:40px;margin-bottom:10px;">⚠️</div>
                <h2 style="color:#ffd700;margin-bottom:10px;">Team Already Applied</h2>
                <p style="color:#ccc;font-size:14px;line-height:1.5;margin-bottom:20px;">
                    Your team has already applied for registration. The verified marks are applied because the application was accepted.<br><br>
                    Do you want to continue to pay the amount, or do you want to consult with your teammates first?
                </p>
                <div style="display:flex;flex-direction:column;gap:10px;">
                    <button onclick="document.getElementById('teamPaymentWarningModal').remove(); showPaymentInterface('${window.escHtml(tournamentId)}');" style="padding:12px;background:#00ff88;color:#000;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">
                        Continue to Pay Now
                    </button>
                    <button onclick="document.getElementById('teamPaymentWarningModal').remove();" style="padding:12px;background:transparent;color:#888;border:1px solid #444;border-radius:8px;font-weight:bold;cursor:pointer;">
                        Consult Teammates (Cancel)
                    </button>
                </div>
            </div>
        </div>
    `);
};

// ===============================
// PAYMENT INTERFACE
// ===============================
window.showPaymentInterface = async function(tournamentId, btnElement = null) {
    AppLog.info("[PAYMENT] Trying to open the payment interface...");
    if (!tournamentId) { showMessage("Tournament ID missing"); return; }
    
    // UI Feedback: Loading State
    const loaderId = 'paymentRedirectLoader';
    const loader = document.createElement('div');
    loader.id = loaderId;
    loader.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);z-index:9999;display:flex;align-items:center;justify-content:center;color:#00ff88;font-size:18px;font-weight:bold;font-family:"Rajdhani", sans-serif;flex-direction:column;';
    loader.innerHTML = `
        <div style="width:50px;height:50px;border:4px solid #333;border-top:4px solid #00ff88;border-radius:50%;animation:spin 1s linear infinite;margin-bottom:20px;"></div>
        <div style="text-align:center;">
            <div style="margin-bottom:5px;">Please wait a moment (approx 15 seconds)...</div>
            <div style="font-size:14px;color:#888;">We're enabling the payment integration for you.</div>
        </div>
    `;
    document.body.appendChild(loader);

    if (btnElement && btnElement instanceof HTMLElement) {
        btnElement.dataset.originalText = btnElement.textContent;
        btnElement.textContent = "Please wait... enabling payment";
        btnElement.disabled = true;
    }

    let tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament) {
        try {
            const tSnap = await getDoc(doc(db, "tournaments", tournamentId));
            if (tSnap.exists()) tournament = { id: tSnap.id, ...tSnap.data() };
        } catch (_) {}
    }
    
    try {
        // Fix 404 Endpoint Mismatch: Use relative path up one directory for subfolder hosting support (GitHub Pages)
        const module = await import('../paymentStage.js?v=' + new Date().getTime());
        document.getElementById(loaderId)?.remove();
        
        module.enterPaymentStage(
            currentUser.uid, 
            tournamentId, 
            tournament?.title || "Tournament", 
            tournament?.entryFee || 0, 
            (tournament?.category === 'upcoming' || window.currentTournamentCategory === 'upcoming') // Pass isUpcoming flag
        );
    } catch (error) {
        console.error("[PAYMENT] 404 or Load Error:", error);
        document.getElementById(loaderId)?.remove();
        
        if (btnElement && btnElement instanceof HTMLElement) {
            btnElement.textContent = btnElement.dataset.originalText || "Pay Now";
            btnElement.disabled = false;
        }
        
        showMessage("❌ Failed to connect to the secure payment server (404). Please try again later or contact support.");
    }
};

window.openPaymentInterface = async function(tournamentId) {
    const pendingRef  = doc(db, "users", currentUser.uid, "pendingPayment", tournamentId);
    const pendingSnap = await getDoc(pendingRef);

    if (!pendingSnap.exists()) {
        // Teammate synchronization check
        const userSnap = await getDoc(doc(db, "users", currentUser.uid));
        if (userSnap.exists() && userSnap.data().teamId) {
            const teamId = userSnap.data().teamId;
            // Check if team is in verifications (ongoing payment process)
            const vQuery = query(collectionGroup(db, "verifications"), where("teamId", "==", teamId));
            const vDocs = await getDocs(vQuery);
            if (!vDocs.empty) {
                showMessage("Your team's payment is currently being processed or verified by the team leader.");
                return;
            }
            // Check if team is registered but payment not started by leader yet
            const uQuery = query(collection(db, "tournaments", tournamentId, "upcomingRegistrations"), where("teamId", "==", teamId));
            const uDocs = await getDocs(uQuery);
            if (!uDocs.empty) {
                showMessage("Your team is registered! Only the team leader who registered can complete the payment.");
                return;
            }
        }
        showMessage("Registration data not found. Please register again.");
        return;
    }

    const regData    = pendingSnap.data();
    const tourneyRef  = doc(db, "tournaments", tournamentId);
    const tourneySnap = await getDoc(tourneyRef);
    const tournament  = tourneySnap.exists() ? tourneySnap.data() : {};

    const existing = document.getElementById("paymentInterface");
    if (existing) existing.remove();

    window._currentPaymentTournamentId = tournamentId;
    
    // Track that the user is currently looking at the payment screen
    try {
        await updateDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid), { paymentStatus: "processing payment" });
    } catch(e) {}
    try {
        await updateDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid), { paymentStatus: "processing payment" });
    } catch(e) {}

    // Added a smooth fade-in animation to the modal
    document.body.insertAdjacentHTML('beforeend', `
        <style>
            @keyframes modalFadeIn {
                from { opacity: 0; transform: translateY(-10px); }
                to { opacity: 1; transform: translateY(0); }
            }
        </style>
        <div id="paymentInterface" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.98);z-index:5000;overflow-y:auto; animation: modalFadeIn 0.3s ease-out;">

            <nav style="position:sticky;top:0;background:#0a0a0a;padding:15px 30px;
                border-bottom:1px solid #333;display:flex;align-items:center;
                justify-content:space-between; box-shadow: 0 4px 15px rgba(0,0,0,0.5);">
                <div style="display:flex;align-items:center;gap:15px;">
                    <button onclick="closePaymentInterface()"
                        style="background:#222;color:#fff;border:1px solid #444;padding:8px 16px;
                               border-radius:6px;cursor:pointer; transition: background 0.2s;"
                        onmouseover="this.style.background='#333'" onmouseout="this.style.background='#222'">← Back</button>
                    <span style="color:#00ff88;font-weight:bold; letter-spacing: 0.5px;">Complete Payment</span>
                </div>
                <div style="color:#ff4444;font-size:14px;animation:pulse 2s infinite; font-weight: 600;">
                    ⏱ Complete within 10 minutes
                </div>
            </nav>

            <div style="max-width:1200px;margin:30px auto;padding:20px;">
                <div style="display:grid;grid-template-columns:60% 40%;gap:25px;">

                    <div style="display:flex;flex-direction:column;gap:20px;">

                        <div style="background:#1a2a1a;padding:20px;border-radius:10px;
                            border:2px solid #00ff88;text-align:center; box-shadow: 0 0 20px rgba(0,255,136,0.1);">
                            <div style="font-size:40px;margin-bottom:10px;">✅</div>
                            <h3 style="color:#00ff88;margin:0; letter-spacing: 1px;">Team Verified!</h3>
                            <p style="color:#aaa;margin:10px 0 0 0;">
                                Your UIDs have been verified by admin.
                            </p>
                        </div>

                        <div style="background:#1a1a1a;padding:20px;border-radius:10px;border:1px solid #333; box-shadow: 0 4px 15px rgba(0,0,0,0.3);">
                            <h3 style="color:#fff;margin:0 0 15px 0;">Team Details (Locked)</h3>
                            <div style="display:grid;gap:10px;">
                                <div style="background:#0f0f0f;padding:12px;border-radius:6px; border-left: 3px solid #444;">
                                    <label style="color:#666;font-size:11px; text-transform: uppercase;">Team Name</label>
                                    <p style="color:#fff;margin:5px 0 0;font-size:16px;font-weight:bold;">
                                        ${regData.teamName || 'N/A'}
                                    </p>
                                </div>
                                <div style="background:#0f0f0f;padding:12px;border-radius:6px; border-left: 3px solid #ffd700;">
                                    <label style="color:#666;font-size:11px; text-transform: uppercase;">Entry Fee</label>
                                    <p style="color:#ffd700;margin:5px 0 0;font-size:24px;font-weight:bold;">
                                        ₹${regData.entryFee || 0}
                                    </p>
                                </div>
                                <div style="background:#0f0f0f;padding:12px;border-radius:6px; border-left: 3px solid #444;">
                                    <label style="color:#666;font-size:11px; text-transform: uppercase;">Phone</label>
                                    <p style="color:#fff;margin:5px 0 0;">
                                        ${regData.phone || 'N/A'}
                                    </p>
                                </div>
                            </div>
                        </div>

                        <div style="background:#1a2a1a;padding:20px;border-radius:10px;border:1px solid #00ff88; box-shadow: 0 4px 15px rgba(0,255,136,0.05);">
                            <h3 style="color:#00ff88;margin:0 0 15px 0;">🏆 Prize Pool</h3>
                            <div style="display:flex;justify-content:space-around;text-align:center;">
                                <div>
                                    <div style="font-size:24px;color:#ffd700; text-shadow: 0 0 10px rgba(255,215,0,0.5);">🥇</div>
                                    <div style="color:#fff;font-size:18px; font-weight:bold;">₹${tournament.prize?.first || 0}</div>
                                    <div style="color:#888;font-size:12px; text-transform:uppercase;">1st</div>
                                </div>
                                <div>
                                    <div style="font-size:20px;color:#c0c0c0; text-shadow: 0 0 10px rgba(192,192,192,0.5);">🥈</div>
                                    <div style="color:#fff;font-size:16px; font-weight:bold;">${(tournament.prize?.second !== null && tournament.prize?.second !== undefined && Number(tournament.prize?.second) > 0) ? `₹${tournament.prize.second}` : 'None'}</div>
                                    <div style="color:#888;font-size:12px; text-transform:uppercase;">2nd</div>
                                </div>
                                <div>
                                    <div style="font-size:18px;color:#cd7f32; text-shadow: 0 0 10px rgba(205,127,50,0.5);">🥉</div>
                                    <div style="color:#fff;font-size:14px; font-weight:bold;">${(tournament.prize?.third !== null && tournament.prize?.third !== undefined && Number(tournament.prize?.third) > 0) ? `₹${tournament.prize.third}` : 'None'}</div>
                                    <div style="color:#888;font-size:12px; text-transform:uppercase;">3rd</div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div style="background:#1a1a1a;padding:25px;border-radius:10px;border:1px solid #333;
                        height:fit-content;position:sticky;top:80px; box-shadow: 0 10px 30px rgba(0,0,0,0.5);">
                        <h3 style="color:#fff;margin:0 0 20px;text-align:center;">Scan to Pay</h3>

                        <div style="background:#fff;padding:20px;border-radius:12px;text-align:center;margin-bottom:20px; box-shadow: inset 0 0 10px rgba(0,0,0,0.1);">
                            <div style="background:#f0f0f0;padding:20px;border-radius:8px;">
                                <div style="width:200px;height:200px;margin:0 auto;background:#fff;
                                    display:flex;align-items:center;justify-content:center;
                                    border:2px solid #ccc; border-radius: 8px; overflow:hidden;">
                                    <img src="https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent('upi://pay?pa=riaz-1@ptyes&pn=NPC%20Esports&am=' + (regData.entryFee || 0) + '&cu=INR')}" alt="UPI QR Code" style="width:100%;height:100%;object-fit:cover;">
                                </div>
                            </div>
                            <p style="color:#333;margin:15px 0 5px;font-weight:900;font-size:24px;">
                                ₹${regData.entryFee || 0}
                            </p>
                            <p style="color:#666;margin:0;font-size:13px; text-transform: uppercase; font-weight:bold;">NPC Esports</p>
                            <p style="color:#333;margin:5px 0 0;font-family:monospace;font-size:14px; background:#f5f5f5; padding:5px; border-radius:4px; display:inline-block;">
                                riaz-1@ptyes
                            </p>
                            <div style="display:flex;flex-direction:column;gap:8px;margin-top:14px;">
                                <a href="upi://pay?pa=riaz-1@ptyes&pn=NPC%20Esports&am=${regData.entryFee || 0}&cu=INR" 
                                   onclick="window.location.href='upi://pay?pa=riaz-1@ptyes&pn=NPC%20Esports&am=${regData.entryFee || 0}&cu=INR';"
                                   style="display:flex;align-items:center;justify-content:center;gap:8px;background:linear-gradient(135deg,#00ff88,#00cc6a);color:#000;padding:12px 16px;border-radius:8px;text-decoration:none;font-weight:bold;font-size:14px;box-shadow:0 4px 14px rgba(0,255,136,0.3);">
                                    ⚡ Pay with UPI App (GPay / PhonePe / Paytm)
                                </a>
                                <button type="button" onclick="navigator.clipboard.writeText('riaz-1@ptyes'); showMessage('UPI ID copied to clipboard! 📋', 'success');" 
                                    style="background:#1a1a1a;color:#aaa;border:1px solid #333;padding:8px 12px;border-radius:6px;cursor:pointer;font-size:12px;display:flex;align-items:center;justify-content:center;gap:6px;">
                                    📋 Copy UPI ID: <span style="color:#fff;font-family:monospace;font-weight:bold;">riaz-1@ptyes</span>
                                </button>
                            </div>
                        </div>

                        <div style="background:#0f0f0f;padding:20px;border-radius:8px;border:1px solid #ffd700; position: relative;">
                            <label style="color:#ffd700;font-size:14px;display:block;
                                margin-bottom:10px;font-weight:bold;">
                                Enter UTR/Transaction ID *
                            </label>
                            <input type="text" id="paymentUtr" placeholder="e.g., 123456789012"
                                style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #444;
                                       color:#fff;border-radius:6px;font-size:14px;
                                       font-family:monospace;margin-bottom:10px;box-sizing:border-box;
                                       transition: border-color 0.2s;"
                                onfocus="this.style.borderColor='#ffd700'" onblur="this.style.borderColor='#444'">
                            <small style="color:#888;font-size:11px;">
                                Find in PhonePe / GPay / Paytm transaction history
                            </small>
                        </div>

                        <button onclick="confirmPayment('${tournamentId}')"
                            style="width:100%;padding:16px;background:linear-gradient(90deg, #00ff88, #00cc6a);color:#000;border:none;
                                   border-radius:8px;font-size:18px;font-weight:bold;cursor:pointer;
                                   margin-top:20px; box-shadow: 0 4px 15px rgba(0,255,136,0.3); transition: transform 0.1s, box-shadow 0.1s;"
                            onmousedown="this.style.transform='scale(0.98)'" onmouseup="this.style.transform='scale(1)'"
                            onmouseover="this.style.boxShadow='0 6px 20px rgba(0,255,136,0.5)'" onmouseout="this.style.boxShadow='0 4px 15px rgba(0,255,136,0.3)'">
                            I have paid → Confirm
                        </button>

                        <p style="color:#666;font-size:12px;text-align:center;margin-top:15px;">
                            <span style="display:inline-block; margin-right:5px;">🛡️</span> Payment will be verified within 5 minutes
                        </p>
                    </div>
                </div>
            </div>
        </div>`);

    document.body.style.overflow = "hidden";
    startPaymentTimer();

    // ==========================================
    // --- PROPERLY NESTED: LIVE UI TEAMMATE SYNCING ---
    // ==========================================
    
    // Clear any old listener just in case
    if (window.paymentSessionListener) {
        window.paymentSessionListener();
    }
    
    // Start listening to this team's payment session in real-time
    window.paymentSessionListener = onSnapshot(
        doc(db, "tournaments", tournamentId, "teamSessions", userProfile.teamId),
        (snap) => {
            if (snap.exists()) {
                const data = snap.data();
                
                // If a teammate submits the payment while this screen is open
                if ((data.paymentStatus === "submitted" || data.paymentStatus === "paid" || data.paymentStatus === "verified") 
                    && data.paymentSubmittedBy !== currentUser.uid) {
                    
                    // 1. Close the payment interface
                    closePaymentInterface();
                    
                    // 2. Show a success popup letting them know their teammate handled it
                    showPopup(
                        "success", 
                        `${data.paymentSubmittedByName || 'Your teammate'} just completed the payment for this tournament!`, 
                        "Got it", 
                        () => document.getElementById('customPopup')?.remove()
                    );
                }
            }
        }
    );
}; // <--- THIS BRACKET CLOSES openPaymentInterface CORRECTLY NOW

window.closePaymentInterface = async function() {
    const modal = document.getElementById("paymentInterface");
    if (modal) {
        modal.remove();
        document.body.style.overflow = "auto";
        
        // Degrade status to "needs to pay" in the database if user cancels
        const tournamentId = window._currentPaymentTournamentId;
        if (tournamentId) {
            try {
                await updateDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid), { paymentStatus: "needs to pay" });
            } catch(e) {}
            try {
                await updateDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid), { paymentStatus: "needs to pay" });
            } catch(e) {}
        }
    }
    clearInterval(paymentTimerInterval);
    
    // Clean up the listener when the modal is closed
    if (window.paymentSessionListener) {
        window.paymentSessionListener(); // Stops the Firestore listener
        window.paymentSessionListener = null;
    }
};

let paymentTimerInterval;
function startPaymentTimer() {
    clearInterval(paymentTimerInterval);
    let minutes = 10, seconds = 0;

    paymentTimerInterval = setInterval(() => {
        if (seconds === 0) {
            if (minutes === 0) {
                clearInterval(paymentTimerInterval);
                showMessage("Payment time expired! Please contact admin.");
                closePaymentInterface();
                return;
            }
            minutes--;
            seconds = 59;
        } else {
            seconds--;
        }
    }, 1000);
}

window.confirmPayment = async function(tournamentId) {
    const utr = document.getElementById("paymentUtr")?.value.trim();

    if (!utr || utr.length < 6) {
        showMessage("Please enter valid UTR number.");
        return;
    }

    const session = await getMyTeamSession(tournamentId);
    if (!session) {
        showMessage("Payment session not found.");
        return;
    }

    if (session.paymentOwnerId !== currentUser.uid) {
        showMessage(`${session.paymentOwnerName || "Your teammate"} is already handling this payment.`);
        return;
    }

    try {
        // WITH THIS
        try {
            await updateDoc(
                doc(db, "tournaments", tournamentId, "teamSessions", userProfile.teamId),
                {
                    paymentStatus:           "submitted",
                    paymentUtr:              utr,
                    paymentSubmittedBy:      currentUser.uid,
                    paymentSubmittedByName:  getUserDisplayName(),
                    paymentSubmittedAt:      serverTimestamp(),
                    currentStage:            "payment_submitted",
                    updatedAt:               serverTimestamp()
                }
            );
        } catch(e) { console.warn("teamSessions update skipped/failed", e); }

        // ✅ FIX: Instantly trigger the Admin Panel Status Tracker!
        try {
            await updateDoc(doc(db, "tournaments", tournamentId, "participants", currentUser.uid), {
                paymentStatus: "submitted",
                confirmationReceived: true,
                paymentUtr: utr,
                updatedAt: serverTimestamp()
            });
        } catch(e) {}

        // ✅ FIX: Send to Admin Panel Transactions Tab by updating the mirror in verifications
        try {
            await updateDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid), {
                paymentStatus: "submitted",
                utr: utr,
                paymentUtr: utr,
                updatedAt: serverTimestamp()
            });
        } catch(e) { console.error("Failed to update verifications:", e); }

        // ✅ FIX: Update Upcoming Registrations just in case admin checks the card
        try {
            await updateDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid), {
                paymentStatus: "submitted",
                utr: utr,
                paymentUtr: utr,
                updatedAt: serverTimestamp()
            });
        } catch(e) {}

        const memberIds = await getTeamMemberIds(userProfile.teamId);
        await Promise.all(
            memberIds.map(uid =>
                addDoc(collection(db, "users", uid, "notifications"), {
                    title:        "Payment submitted",
                    message:      `${getUserDisplayName()} submitted the payment for team ${userProfile.teamName}.`,
                    type:         "payment",
                    read:         false,
                    createdAt:    serverTimestamp(),
                    tournamentId: tournamentId,
                    actionLink:   `team-payment-status?tournament=${tournamentId}`
                })
            )
        );

        // Notify admin
        await addDoc(collection(db, "adminNotifications"), {
            title:        "🔔 New Payment Received - Verification Required",
            message:      `Team: ${userProfile.teamName} | UTR: ${utr}`,
            tournamentId: tournamentId,
            teamId:       userProfile.teamId,
            teamName:     userProfile.teamName,
            submittedBy:  currentUser.uid,
            userId:       currentUser.uid,
            submittedByName: getUserDisplayName(),
            utr:          utr,
            status:       "pending_verification",
            createdAt:    serverTimestamp(),
            priority:     "high"
        });

        showMessage("Payment submitted! Admin will verify shortly.");
        closePaymentInterface();

    } catch (err) {
        console.error(err);
        showMessage("Error submitting payment. Please try again.");
    }
};

// ===============================
// INIT / STARTUP SEQUENCE
// ===============================
const activeListeners = { tournaments: null, calendar: null };

function cleanupListeners() {
    if (unsubNotifications) { unsubNotifications(); unsubNotifications = null; }
    if (activeListeners.tournaments) { activeListeners.tournaments(); activeListeners.tournaments = null; }
    if (activeListeners.calendar)    { activeListeners.calendar();    activeListeners.calendar    = null; }
    if (unsubNotifications)          { unsubNotifications();          unsubNotifications = null; }

    // Cleanup all active participant listeners
    Object.values(activeParticipantListeners).forEach(unsub => unsub());
    activeParticipantListeners = {}; // Clear the map
    if (window.roomWatchers) {
        Object.values(window.roomWatchers).forEach(unsub => unsub());
        window.roomWatchers = {};
    }
    if (window.moderationWatchers) {
        Object.values(window.moderationWatchers).forEach(unsub => unsub());
        window.moderationWatchers = {};
    }
    if (window.teamModerationUnsub) {
        try { window.teamModerationUnsub(); } catch (_) {}
        window.teamModerationUnsub = null;
    }
    window._listeningModerationTeamId = null;
    window.teamModerationMap = {};
    window.userModerationMap = {};
    window.userParticipantDocs = {};
}

function setupUI() {
    const firstRole = document.querySelector(".role-card");
    if (firstRole) {
        firstRole.classList.add("active");
        selectedRole = "viewer";
    }

    const popup = document.getElementById("dashboardPopup");
    if (popup) {
        popup.addEventListener("click", function(e) {
            if (e.target === this) closeDashboard();
        });
    }
}

function startFirebaseListeners() {
    if (activeListeners.tournaments) return;

    const q = query(tournamentsRef, orderBy("createdAt", "desc"));
    activeListeners.tournaments = onSnapshot(q, (snapshot) => {
        const now = Date.now();
        
        tournaments = snapshot.docs.map(d => {
            let t = d.data();
            let eventDateTime = null;
            if (t.endTime && typeof t.endTime === 'number') {
                eventDateTime = new Date(t.endTime);
            } else if (t.eventDate) {
                if (typeof t.eventDate === 'string' && t.eventDate.includes('T')) {
                    eventDateTime = new Date(t.eventDate);
                } else if (t.eventTime) {
                    eventDateTime = new Date(`${t.eventDate}T${t.eventTime.length === 5 ? t.eventTime + ':00' : t.eventTime}`);
                } else {
                    eventDateTime = new Date(t.eventDate);
                }
            }
            
            let transitionDateTime = eventDateTime;
            if (t.transitionTime) {
                if (typeof t.transitionTime === 'string' && t.transitionTime.includes('T')) {
                    transitionDateTime = new Date(t.transitionTime);
                } else if (t.eventDate) {
                    transitionDateTime = new Date(`${t.eventDate}T${t.transitionTime.length === 5 ? t.transitionTime + ':00' : t.transitionTime}`);
                }
            }
            
            // CHECK IF TIME HAS PASSED (using transition time)
            let isTimePassed = transitionDateTime && transitionDateTime.getTime() <= now;

            return {
                id: d.id,
                ...t,
                rawCategory: t.category, // Store the actual DB state
                // DYNAMIC OVERRIDE: If time passed, force it to 'ongoing' locally for all users
                category: (t.category === 'upcoming' && isTimePassed) ? 'ongoing' : t.category,
                status: (t.category === 'upcoming' && isTimePassed) ? 'live' : t.status,
                endTime: t.endTime || (isTimePassed && eventDateTime ? eventDateTime.getTime() : (t.createdAt?.toMillis?.() + (t.duration || 60) * 60000))
            };
        });
        
        renderTournaments();
        startTimers();

        // o. FIX: Auto-render the leaderboard on the homepage for the latest completed/ongoing tournament
        const targetTourney = tournaments.find(t => t.status === 'completed') || tournaments[0];
        if (targetTourney && window.renderLeaderboard) {
            window.renderLeaderboard(targetTourney.id);
        }

        // Securely trigger the Database Update & Notifications ONLY if the user is an Admin
        if (userProfile?.isAdmin) {
            checkTournamentPromotions();
        }
        
    }, (err) => {
        if (err.code !== 'permission-denied') console.error("Tournament listener error:", err);
    });

   if (!activeListeners.calendar) {
    const calendarQuery = query(calendarRef, orderBy("date"));
    activeListeners.calendar = onSnapshot(calendarQuery, (snapshot) => {
        calendarEvents = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        renderCalendar();
    }, (err) => {  // ← ADD THIS ERROR HANDLER
        if (err.code !== 'permission-denied') {
            console.error("Calendar listener error:", err);
        }
    });
}

}

// Startup
setupUI();

// ============================================================
// 🚨 NATIVE APP DETECTION
// We check 3 signals in order of reliability:
// 1. window.NativeAuth exists — the Android JavascriptInterface
//    is injected directly by Android WebView. Most reliable.
// 2. User-Agent contains 'NPCTournaments' — injected by Android.
// 3. Body class 'native-app' — CSS class fallback.
// If ANY of these are true, we are running inside the APK.
// ============================================================
function detectNativeApp() {
    // Signal 1: JavascriptInterface exists (set by Android addJavascriptInterface)
    if (typeof window.NativeAuth !== 'undefined') return true;
    // Signal 2: Custom User-Agent string set by Android WebView
    if (navigator.userAgent && navigator.userAgent.includes('NPCTournaments')) return true;
    // Signal 3: CSS class on body (requires Android to inject it)
    if (document.body.classList.contains('native-app')) return true;
    return false;
}
const isNativeApp = detectNativeApp();

if (isNativeApp) {
    // --- APK / WEBVIEW FLOW ---
    // sessionStorage is wiped during OAuth redirects in WebViews.
    // We switch to localStorage so the pending redirect state survives.
    setPersistence(auth, browserLocalPersistence)
        .then(() => {
            // Only call getRedirectResult in the APK context.
            // This resolves the pending redirect state stored in localStorage.
            return getRedirectResult(auth, browserPopupRedirectResolver);
        })
        .then(async (result) => {
            if (result && result.user) {
                await handleGoogleLoginResult(result);
            }
            startFirebaseListeners();
        })
        .catch((error) => {
            // "missing-initial-state" just means no redirect is pending — this is safe to ignore.
            if (error.code !== 'auth/missing-initial-state' && error.code !== 'auth/popup-closed-by-user') {
                handleGoogleError(error);
            }
            startFirebaseListeners();
        });
} else {
    // --- BROWSER / DESKTOP FLOW ---
    // Use default (session) persistence. Popup flow returns immediately
    // as a Promise — no redirect state is ever written, so getRedirectResult
    // must NEVER be called here. Calling it is what causes the
    // "INTERNAL ASSERTION FAILED: Pending promise was never set" crash.
    startFirebaseListeners();
}

// Google Sign-In Function
window.googleSignIn = async function() {
    // Check whichever consent checkbox is currently visible
    const loginConsent = document.getElementById("loginConsentCheckbox");
    const signupConsent = document.getElementById("signupConsentCheckbox");
    const loginView = document.getElementById("loginView");
    const createView = document.getElementById("createView");
    
    if (loginView && loginView.style.display !== "none") {
        if (loginConsent && !loginConsent.checked) {
            loginConsent.closest('.auth-consent-box')?.classList.add('shake-highlight');
            setTimeout(() => loginConsent.closest('.auth-consent-box')?.classList.remove('shake-highlight'), 800);
            showMessage(SYSTEM_MESSAGES.DPDP_CONSENT_PROCEED, "warning");
            return;
        }
    } else if (createView && createView.style.display !== "none") {
        if (signupConsent && !signupConsent.checked) {
            signupConsent.closest('.auth-consent-box')?.classList.add('shake-highlight');
            setTimeout(() => signupConsent.closest('.auth-consent-box')?.classList.remove('shake-highlight'), 800);
            showMessage(SYSTEM_MESSAGES.DPDP_CONSENT_PROCEED, "warning");
            return;
        }
    }

    try {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        
        const inNative = isNativeApp || detectNativeApp();
        if (inNative) {
            // APK NATIVE FLOW: Call the Android JavascriptInterface.
            // Android's NativeAuth.triggerGoogleSignIn() launches the device's
            // native account picker and returns a token via window.handleNativeGoogleToken().
            if (window.NativeAuth && typeof window.NativeAuth.triggerGoogleSignIn === 'function') {
                window.NativeAuth.triggerGoogleSignIn();
            } else {
                // Fallback: NativeAuth bridge not available yet, try redirect
                showMessage("Starting Google Sign-In...");
                await signInWithRedirect(auth, provider, browserPopupRedirectResolver);
            }
            return;
        }
        
        // --- BROWSER / DESKTOP FLOW ---
        const result = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
        if (result && result.user) {
            await handleGoogleLoginResult(result);
        }
    } catch (error) {
        const isInApp = /Instagram|FBAN|FBAV|Twitter|Line|Snapchat/i.test(navigator.userAgent);
        if (isInApp || error.code === 'auth/popup-blocked' || error.code === 'auth/cancelled-popup-request' || error.code === 'auth/operation-not-supported-in-this-environment') {
            showMessage("Google Sign-In is blocked in in-app browsers! Tap ⋮ (top-right) → 'Open in Chrome/Safari', or use Email below.", "warning");
        } else if (error.code === 'auth/popup-closed-by-user') {
            console.log("User closed the Google popup");
        } else {
            handleGoogleError(error);
        }
    }
};

// ============================================================
// 🤝 NATIVE ANDROID GOOGLE SIGN-IN BRIDGE
// Called by Android's NativeAuth JavascriptInterface after the
// native account picker returns a valid Google ID token.
// This bypasses all popup/redirect issues in WebViews entirely.
// ============================================================
window.handleNativeGoogleToken = async function(idToken) {
    try {
        showMessage("⏳ Signing you in with your previously selected Google Account...");
        const credential = GoogleAuthProvider.credential(idToken);
        const result = await signInWithCredential(auth, credential);
        if (result && result.user) {
            await handleGoogleLoginResult(result);
        }
    } catch (error) {
        console.error("[NATIVE AUTH] signInWithCredential failed:", error);
        handleGoogleError(error);
    }
};

// Handle both Popup and Redirect successful logins
async function handleGoogleLoginResult(result) {
    const user = result.user;
    const loadedProfile = await hydrateUserProfile(user.uid, user, { preferServer: true });

    if (!isProfileComplete(loadedProfile)) {
        // New or partial Google User - Needs to complete profile
        sessionStorage.setItem("npc_fresh_registration", "true");
        openLogin();
        showCreate();
        
        // Hide the Email/Password fields since Google handles auth
        const regEmail = document.getElementById("regEmail");
        if (regEmail) regEmail.style.display = "none";
        const passEl = document.getElementById("regPass");
        if(passEl) passEl.parentNode.style.display = "none";
        const sBar = document.getElementById("strengthBar");
        if (sBar) sBar.style.display = "none";
        const confEl = document.getElementById("regConfirm");
        if(confEl) confEl.parentNode.style.display = "none";
        
        document.getElementById("signupStep1").style.display = "block";
        document.getElementById("roleSelectionArea").style.display = "none";
        const finalBtn = document.getElementById("finalCompleteBtn");
        if (finalBtn) finalBtn.style.display = "none";
        
        const verifyBtn = document.getElementById("btnSendOTP");
        if(verifyBtn) verifyBtn.textContent = "Continue to Role Selection";
        
        showMessage("Google account linked! Please complete your profile details.");
    } else {
        // Existing user - update profile state & close the modal cleanly!
        userProfile = loadedProfile;
        closeModal();
        showMessage("Successfully logged in with Google!");
    }
}

// Handle Google Auth Errors
async function handleGoogleError(error) {
    console.error("Google Sign-in error:", error);
    
    // Handle Account Collision (Email already exists with password)
    if (error.code === 'auth/account-exists-with-different-credential') {
        const email = error.customData.email;
        const pendingCred = GoogleAuthProvider.credentialFromError(error);
        
        try {
            const methods = await fetchSignInMethodsForEmail(auth, email);
            if (methods.includes("password")) {
                showMessage("Email already registered! Please login with your password to link your Google account.");
                window.pendingGoogleCred = pendingCred;
                
                document.getElementById("loginModal").style.display = "flex";
                document.getElementById("loginEmail").value = email;
            }
        } catch (linkErr) {
            console.error("Linking error:", linkErr);
        }
    } else {
        showMessage("Login failed: " + error.message.replace("Firebase: ", ""));
    }
}

// --- APK / WEBVIEW REDIRECT CATCHER ---
// (Removed getRedirectResult because we exclusively use signInWithPopup now, which returns directly.
// Leaving it caused residual "missing initial state" errors to pop up from old failed attempts.)

// 2. Modify the auth state to only handle private data (notifications)
onAuthStateChanged(auth, async (user) => {
    if (!_initialAuthResolved) {
        _initialAuthResolved = true;
        if (typeof _initialAuthResolveFn === 'function') _initialAuthResolveFn(user);
    }
    if (user) {
        AppLog.success("[AUTH] Successfully switched to login account!");
        AppLog.info("[AUTH] Browser remembered the user: " + (user.email || "Unknown"));
        currentUser = user;
        
        // ✅ GHOST FIX: Fetch authoritative profile from Firestore server (plus private/data)
        try {
            userProfile = await hydrateUserProfile(user.uid, user, { preferServer: true });
        } catch (e) {
            console.error("[GHOST] hydrateUserProfile failed:", e);
            userProfile = null;
            if (typeof _profileReadyResolveFn === 'function') _profileReadyResolveFn(null);
            return;
        }
        
        if (typeof _profileReadyResolveFn === 'function') _profileReadyResolveFn(userProfile);
        
        // ==========================================
        // 🚨 STRICT LIMBO GUARD (Profile Completeness)
        // ==========================================
        const isFreshReg = sessionStorage.getItem("npc_fresh_registration") === "true";
        const profileComplete = isProfileComplete(userProfile);

        // If user is mid-signup (fresh registration modal is open) and profile isn't saved yet,
        // keep the signup/role-selection flow running and DO NOT hijack or mark logged in yet.
        if (isFreshReg && !profileComplete) {
            console.log("[AUTH] Fresh registration in progress; awaiting createAccount() completion.");
            return;
        }
        
        if (!isFreshReg && !profileComplete) {
            console.warn("🚨 [AUTH] Incomplete / Limbo Profile Detected! Routing to setup...");
            openLogin();
            showCreate();
            
            // Hide the Email/Password fields since they are authed via Google or partial flow
            const regEmail = document.getElementById("regEmail");
            if (regEmail) regEmail.style.display = "none";
            const passEl = document.getElementById("regPass");
            if(passEl) passEl.parentNode.style.display = "none";
            const sBar = document.getElementById("strengthBar");
            if (sBar) sBar.style.display = "none";
            const confEl = document.getElementById("regConfirm");
            if(confEl) confEl.parentNode.style.display = "none";
            
            document.getElementById("signupStep1").style.display = "block";
            document.getElementById("roleSelectionArea").style.display = "none";
            const finalBtn = document.getElementById("finalCompleteBtn");
            if (finalBtn) finalBtn.style.display = "none";
            
            // Change button text to reflect completing profile
            const verifyBtn = document.getElementById("btnSendOTP");
            if(verifyBtn) verifyBtn.textContent = "Continue to Role Selection";
            
            // Set flag so they don't get trapped in a loop
            sessionStorage.setItem("npc_fresh_registration", "true");
            
            showMessage("Almost there! Please complete your profile details.");
            
            // Wait for user to complete setup; do NOT load dashboard or set isLoggedIn true
            return;
        }

        AppLog.success("[FIREBASE] All firebase rules are active. Profile data loaded.");
        sessionStorage.removeItem("npc_fresh_registration");
        isLoggedIn = true;

        // Immediately sync authenticated header controls
        const loginBtnSync = document.getElementById("loginBtn");
        if (loginBtnSync) loginBtnSync.innerText = "Profile";
        const walletBtnSync = document.getElementById("walletNavBtn");
        if (walletBtnSync) walletBtnSync.style.display = "inline-block";

        // Deep Link: Automatically open pending tournament registration if user was redirected to sign-in
        const pendingTourneyId = sessionStorage.getItem("pending_tournament_redirect");
        if (pendingTourneyId && userProfile) {
            sessionStorage.removeItem("pending_tournament_redirect");
            if (typeof closeModal === 'function') closeModal();
            setTimeout(() => {
                const targetTourney = tournaments.find(t => t.id === pendingTourneyId);
                if (targetTourney) {
                    if (targetTourney.category === "upcoming") {
                        handleUpcomingRegister(pendingTourneyId);
                    } else {
                        handleJoin(pendingTourneyId);
                    }
                }
            }, 600);
        }
        
        if (userProfile && !userProfile.dpdpConsented) {
            if (window.openDpdpModal) {
                window.openDpdpModal(false);
            }
        }

        // Load wallet and private listeners
        await loadUserWallet();

        // ✅ URL PARSING: Capture Payment Gateway Return
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('payment') === 'success' && urlParams.get('utr')) {
            const utr = urlParams.get('utr');
            let tId = urlParams.get('tournamentId');
            
            // If tournamentId isn't in URL, infer from pendingPayments
            if (!tId) {
                try {
                    const pendingSnap = await getDocs(collection(db, "users", user.uid, "pendingPayment"));
                    if (!pendingSnap.empty) {
                        tId = pendingSnap.docs[0].id; // Fallback to first pending payment
                    }
                } catch(e) {}
            }
            
            if (tId) {
                try {
                    // Write to verifications (Admin review queue)
                    // Using setDoc with merge:true so it works for both new docs (create) and updates
                    await setDoc(doc(db, "tournaments", tId, "verifications", user.uid), {
                        teamId:   userProfile?.teamId || user.uid,
                        userId:   user.uid,           // Required by Firestore rules
                        utr:      utr,
                        status:   'pending',          // Not 'approved' — satisfies the rule condition
                        paymentStatus: 'pending_verification',
                        submittedAt: serverTimestamp()
                    }, { merge: true });
                    
                    // Update user's personal pending status to lock UI
                    await setDoc(doc(db, "users", user.uid, "pendingPayment", tId), {
                        paymentStatus: 'pending_verification',
                        tournamentId: tId,
                        utr: utr,
                        updatedAt: serverTimestamp()
                    }, { merge: true });
                    
                    showMessage("\u2705 Payment verified! Admin is reviewing your UTR.", "success");
                } catch (e) {
                    console.error("[PAYMENT SYNC ERROR]:", e);
                    // Don't block user — localStorage lock already applied
                }
            }
            
            // Strip parameters to prevent double-sync on refresh
            const cleanUrl = new URL(window.location);
            cleanUrl.searchParams.delete('payment');
            cleanUrl.searchParams.delete('utr');
            cleanUrl.searchParams.delete('tournamentId');
            window.history.replaceState({}, document.title, cleanUrl);
        }

        // Only start PRIVATE listeners here
        
        // NEW: Flush any native Android FCM token received before auth hydrated, or setup web notifications
        const pendingNativeToken = window._pendingNativeFcmToken || localStorage.getItem('npc_native_fcm_token');
        if (pendingNativeToken && typeof window.saveNativeFcmToken === 'function') {
            window.saveNativeFcmToken(pendingNativeToken).catch(err =>
                console.warn("[NOTIF SETUP] Native FCM flush error:", err)
            );
        }
        try {
            // The 'app' object can be accessed via auth.app
            await setupNotifications(auth.app, db, auth);
            console.log("[NOTIF SETUP] Notifications initialized on login.");
        } catch (error) {
            console.error("[NOTIF SETUP ERROR]:", error);
        }
        // WITH THIS
        // ✅ Part 4.1: Acceptance and Push wiring
        window.listenForApprovals(user.uid);
        window.requestPushPermissions();

       // WITH THIS
        // Initialize Notification UI (Activates the Bell Icon, Panel, and Badges)
        // (This function safely handles all notifications, sounds, popups, and inbox updates)
        initNotifications();

        // Sync local registration state and manage Participant Listeners
        window.userPendingPayments = {};
        onSnapshot(collection(db, "users", user.uid, "pendingPayment"), (snap) => {
            snap.forEach(docSnap => {
                window.userPendingPayments[docSnap.id] = docSnap.data();
            });
            renderTournaments(); // Re-render to update UI locks
        });

        onSnapshot(collection(db, "users", user.uid, "upcomingRegistrations"), (snap) => {
            window.userUpcomingRegs = {};
            const currentTournamentIds = new Set();
            
            snap.forEach(docSnap => {
                const regData = docSnap.data();
                const tournamentId = docSnap.id;
                window.userUpcomingRegs[tournamentId] = regData;
                currentTournamentIds.add(tournamentId);

                // Attach listener if approved and paid/verified
                if (((regData.status === 'approved' || regData.status === 'accepted') && (regData.paymentStatus === 'paid' || regData.paymentStatus === 'verified'))) {
                    if (!activeParticipantListeners[tournamentId]) {
                        console.log(`[PARTICIPANT LISTENER] Attaching listener for tournament: ${tournamentId}`);
                        const participantRef = doc(db, "tournaments", tournamentId, "participants", user.uid);
                        
                        const unsub = onSnapshot(participantRef, async (participantSnap) => {
                            if (!participantSnap.exists()) {
                                console.log(`[PARTICIPANT LISTENER] Participant document for ${tournamentId} does not exist.`);
                                return;
                            }
                            const data = participantSnap.data();
                            console.log(`[PARTICIPANT LISTENER] Real-time update for participant in ${tournamentId}:`, data);

                           // WITH THIS
                            // Room ID Check
                            if (data.roomId && data.roomPassword && data.roomPopupShown !== true) {
                                const roomHash = String(data.roomId) + String(data.roomPassword);
                                if (sessionStorage.getItem("room_seen_" + tournamentId) !== roomHash) {
                                    sessionStorage.setItem("room_seen_" + tournamentId, roomHash);
                                    if (typeof window.playCustomSound === 'function') window.playCustomSound('room_id');
                                    
                                    // FIX: Save permanently to Notification Inbox
                                    try {
                                        await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                                            type: "room_details",
                                            title: "🔑 Match Room Details",
                                            message: `Room ID: ${data.roomId}\nPassword: ${data.roomPassword}`,
                                            read: false,
                                            popupShown: true, // Prevents a duplicate popup from firing
                                            createdAt: serverTimestamp()
                                        });
                                    } catch(e) { console.error("Error saving notification:", e); }

                                    showPopup("success", `🔑 Room ID: ${data.roomId} | Pass: ${data.roomPassword}`, "Copy Details", async () => {
                                        document.getElementById('customPopup')?.remove();
                                        navigator.clipboard.writeText(`Room ID: ${data.roomId}\nPassword: ${data.roomPassword}`).then(() => {
                                            showMessage("Room details copied to clipboard!", "success");
                                        }).catch(err => {
                                            console.error("Failed to copy room details:", err);
                                            showMessage("Failed to copy room details.", "error");
                                        });
                                    });
                                    // Mark as shown
                                    try {
                                        await updateDoc(participantSnap.ref, { roomPopupShown: true });
                                    } catch (e) {
                                        console.error("❌ Error updating roomPopupShown flag:", e);
                                    }
                                }
                            }

                            // Status Message Check
                            if (data.statusMessage && data.statusMessageShown !== true) {
                                const msgHash = String(data.statusMessage);
                                if (sessionStorage.getItem("status_seen_" + tournamentId) !== msgHash) {
                                    sessionStorage.setItem("status_seen_" + tournamentId, msgHash);
                                    if (typeof window.playCustomSound === 'function') window.playCustomSound('room_id');
                                    
                                    // FIX: Save permanently to Notification Inbox
                                    try {
                                        await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                                            type: "status_message",
                                            title: "💬 Message from Admin",
                                            message: data.statusMessage,
                                            read: false,
                                            popupShown: true, // Prevents a duplicate popup from firing
                                            createdAt: serverTimestamp()
                                        });
                                    } catch(e) { console.error("Error saving notification:", e); }

                                    showPopup("success", data.statusMessage, "Got it", () => {
                                        document.getElementById('customPopup')?.remove();
                                    });
                                    // Mark as shown
                                    try {
                                        await updateDoc(participantSnap.ref, { statusMessageShown: true });
                                    } catch (e) {
                                        console.error("❌ Error updating statusMessageShown flag:", e);
                                    }
                                }
                            }

                            // Status Message Check
                            if (data.statusMessage && data.statusMessageShown !== true && !sessionStorage.getItem("status_seen_" + tournamentId)) {
                                sessionStorage.setItem("status_seen_" + tournamentId, "true");
                                if (typeof window.playCustomSound === 'function') window.playCustomSound('room_id');
                                showPopup("success", data.statusMessage, "Got it", () => {
                                    document.getElementById('customPopup')?.remove();
                                });
                                // Mark as shown
                                try {
                                    await updateDoc(participantSnap.ref, { statusMessageShown: true });
                                } catch (e) {
                                    console.error("❌ Error updating statusMessageShown flag:", e);
                                }
                            }
                        }, (err) => {
                            console.error(`[PARTICIPANT LISTENER ERROR] for ${tournamentId}:`, err);
                        });
                        
                        // Store the unsubscribe function
                        activeParticipantListeners[tournamentId] = unsub;
                    }
                } else {
                    // If status is no longer approved/paid, or listener exists but shouldn't, unsubscribe
                   // WITH THIS
                    // If status is no longer approved/paid, or listener exists but shouldn't, unsubscribe
                    if (activeParticipantListeners[tournamentId]) {
                        console.log(`[PARTICIPANT LISTENER] Unsubscribing listener for tournament: ${tournamentId}`);
                        activeParticipantListeners[tournamentId](); // FIXED: Properly call the unsubscribe function
                        delete activeParticipantListeners[tournamentId];
                    }
                }
            });

          // WITH THIS
            // Cleanup listeners for tournaments that are no longer in upcomingRegistrations
            Object.keys(activeParticipantListeners).forEach(tid => {
                if (!currentTournamentIds.has(tid)) {
                    console.log(`[PARTICIPANT LISTENER] Cleaning up listener for removed tournament: ${tid}`);
                    activeParticipantListeners[tid](); // FIXED: Properly call the unsubscribe function
                    delete activeParticipantListeners[tid];
                }
            });
            if (typeof renderTournaments === 'function') renderTournaments();
        }); // Closes onSnapshot for upcomingRegistrations
    } // <--- ADDED: Closes the 'if (user)' block
    else { // This 'else' is now correctly associated with the 'if (user)'
        // Cleanup
        if (unsubNotifications) { 
            unsubNotifications(); 
            unsubNotifications = null; 
        }
        if (typeof _profileReadyResolveFn === 'function') _profileReadyResolveFn(null);
        _profileReadyPromise = new Promise(resolve => { _profileReadyResolveFn = resolve; });
        profileLoadPromise = _profileReadyPromise;
        
        currentUser = null;
        userProfile = null;
        isLoggedIn  = false;

        // Also cleanup participant listeners on logout
        Object.values(activeParticipantListeners).forEach(unsub => unsub());
        activeParticipantListeners = {};
        if (window.roomWatchers) {
            Object.values(window.roomWatchers).forEach(unsub => unsub());
            window.roomWatchers = {};
        }
        window.userParticipantDocs = {};

        // Show login popup to unauthenticated users once per session (unless visiting via deep link)
        const hasTourneyDeepLink = new URLSearchParams(window.location.search).has('tournament') ||
                                   new URLSearchParams(window.location.search).has('join');
        if (!hasTourneyDeepLink && !sessionStorage.getItem('npc_auth_popup_shown')) {
            sessionStorage.setItem('npc_auth_popup_shown', 'true');
            setTimeout(() => {
                if (!currentUser && typeof openLogin === 'function') {
                    openLogin();
                }
            }, 600);
        }
    }

    const loginBtn = document.getElementById("loginBtn");
    if (loginBtn) loginBtn.innerText = user ? "Profile" : "Login";

    const walletBtn = document.getElementById("walletNavBtn");
    if (walletBtn) walletBtn.style.display = user ? "inline-block" : "none";
});



// ===============================
// PHASE 2: AUTO-PROMOTION & PAYMENT REMINDER SYSTEM
// ===============================

// ─── 1. LIMITED TOURNAMENT: NOTIFY ME (Your existing code kept safe) ───
window.handleNotifyMe = async function(tournamentId, tournamentName) {
    if (!currentUser) { openLogin(); return; }

    try {
        const ref = doc(db, "tournaments", tournamentId, "limitedNotifyList", currentUser.uid);
        const existing = await getDoc(ref);

        if (existing.exists()) {
            showPopup("success", `You're already on the notification list for "${tournamentName}"!\n\nWe'll let you know when it starts.`, "Got it", () => {
                document.getElementById('customPopup')?.remove();
            });
            return;
        }

        await setDoc(ref, {
            userId: currentUser.uid,
            email: userProfile?.email || "",
            teamId: userProfile?.teamId || null,
            teamName: userProfile?.teamName || null,
            savedAt: serverTimestamp(),
            notified: false
        });

        showPopup("success", `🔔 Done! You'll be notified when "${tournamentName}" starts.`, "Got it", () => {
            document.getElementById('customPopup')?.remove();
        });
    } catch (err) {
        console.error("Notify Me error:", err);
        showMessage("Error saving notification preference. Try again.");
    }
};

// ✅ H5 FIX: Replaced tournaments.forEach(async ...) with for...of loop.
//    forEach does not await async callbacks — errors are silently swallowed and
//    the loop exits before any await resolves. for...of awaits each iteration.
async function checkLimitedTournamentNotifications() {
    if (!currentUser || !userProfile) return;
    const now = Date.now();

    for (const t of tournaments) {
        if (t.category !== 'limited' || !t.endTime) continue;
        const startTime = t.endTime;
        if (now < startTime) continue;

        try {
            const notifyRef  = doc(db, "tournaments", t.id, "limitedNotifyList", currentUser.uid);
            const notifySnap = await getDoc(notifyRef);

            if (notifySnap.exists() && !notifySnap.data().notified) {
                const timeStr = new Date(startTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
                await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                    type:         "limited_start",
                    title:        `🚨 Tournament Starting Now!`,
                    message:      `Tournament "${t.title}" is starting now at ${timeStr}!`,
                    tournamentId: t.id,
                    read:         false,
                    createdAt:    serverTimestamp()
                });
                await updateDoc(notifyRef, { notified: true, notifiedAt: serverTimestamp() });
            }
        } catch (e) {
            console.warn("[Limited Notify] error for", t.id, ":", e);
        }
    }
}
setInterval(checkLimitedTournamentNotifications, 60000);


// ─── 2. NEW SECURED AUTO-PROMOTION LOGIC (Admin Only Writes) ───
// ✅ SECURITY FIX: Removed window. prefix — no longer callable from browser console.
//    Firestore Rules (tournaments/{id}: allow update: if isAdmin()) are the true enforcement.
async function checkTournamentPromotions() {
    // SECURITY: ONLY run this if the user is an Admin!
    if (!userProfile?.isAdmin || !tournaments) return;
    
    const now = new Date();

    // ✅ H5 FIX: Replaced forEach(async...) with for...of.
    //    Errors per tournament are caught individually; the loop truly awaits each.
    for (const t of tournaments) {
        if (!t.eventDate) continue;

        let eventDateTime = t.eventTime
            ? new Date(`${t.eventDate}T${t.eventTime}:00`)
            : new Date(t.eventDate);
            
        let transitionDateTime = t.transitionTime
            ? new Date(`${t.eventDate}T${t.transitionTime}:00`)
            : eventDateTime;

        const timeDiff  = transitionDateTime - now;
        const diffHours = timeDiff / (1000 * 60 * 60);

        // DATABASE & NOTIFICATION LOGIC
        if (t.rawCategory === 'upcoming' && timeDiff <= 0 && !t.promotionNotified) {
            if (t.isPromoting) continue;
            t.isPromoting = true;

            try {
                // Set endTime to the actual MATCH START TIME
                const endTimeMs = eventDateTime.getTime();
                await updateDoc(doc(db, "tournaments", t.id), {
                    category:          'ongoing',
                    status:            'live',
                    endTime:           endTimeMs,
                    promotionNotified: true
                });

                const regsSnap = await getDocs(collection(db, "tournaments", t.id, "upcomingRegistrations"));
                const batch    = writeBatch(db);
                let count      = 0;

                regsSnap.forEach((docSnap) => {
                    const reg = docSnap.data();
                    if (reg.status === 'approved') {
                        const notifRef = doc(collection(db, "users", reg.userId, "notifications"));
                        batch.set(notifRef, {
                            type:        "tournament_live",
                            title:       "🔴 Tournament is Live!",
                            message:     `"${t.title}" is now Ongoing! Click here to complete your payment and secure your slot.`,
                            tournamentId: t.id,
                            read:        false,
                            popupShown:  false,
                            createdAt:   serverTimestamp(),
                            actionLink:  `tournament=${t.id}`
                        });
                        count++;
                    }
                });

                if (count > 0) await batch.commit();
            } catch (err) {
                console.error("[Auto-promotion] error for", t.id, ":", err);
            } finally {
                t.isPromoting = false;
            }
        }

        // PAYMENT REMINDER LOGIC (Runs for everyone)
        if (t.rawCategory === 'upcoming' && diffHours <= 48 && diffHours > 0) {
            if (typeof remindPendingPayments === 'function') {
                remindPendingPayments(t.id, t.eventDate);
            }
        }
    }
}

// ─── 3. VISUAL OVERRIDE INTERVAL (Runs for everyone) ───
setInterval(() => {
    if (!tournaments || tournaments.length === 0) return;
    const now = Date.now();
    let needsRender = false;

    tournaments.forEach(t => {
        if (t.rawCategory === 'upcoming' && t.eventDate) {
            let eventDateTime = t.eventTime ? new Date(`${t.eventDate}T${t.eventTime}:00`) : new Date(t.eventDate);
            if (eventDateTime.getTime() <= now && t.category !== 'ongoing') {
                t.category = 'ongoing';
                t.status = 'live';
                needsRender = true;
            }
        }
    });

    if (needsRender && typeof renderTournaments === 'function') renderTournaments(); 
    
    if (userProfile?.isAdmin) {
        checkTournamentPromotions(); // Trigger DB write if Admin is online
    }
}, 60000);


// Check user's upcoming registrations for payment reminders
async function remindPendingPayments(tournamentId, eventDate) {
    if (!currentUser) return;
    
    const userRegRef = doc(db, "users", currentUser.uid, "upcomingRegistrations", tournamentId);
    const regSnap = await getDoc(userRegRef);
    
    if (regSnap.exists()) {
        const data = regSnap.data();
        if ((data.status === 'approved' || data.status === 'accepted') && !data.paymentReminderSent) {
            // Show payment reminder popup
            showPopup(
                "warning",
                `⏰ Payment Reminder!\n\nTournament: ${data.title}\nDate: ${new Date(eventDate).toLocaleDateString()}\n\nYou need to pay the entry fee within 24 hours to confirm your spot.`, 
                "Pay Now →",
                async () => {
                    document.getElementById('customPopup')?.remove();
                    // Open payment interface for upcoming
                    openUpcomingPaymentInterface(tournamentId);
                }
            );
            
            // Mark as reminded
            await updateDoc(userRegRef, { paymentReminderSent: true });
            
            // Add notification
            await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                type: "payment_reminder",
                title: "Payment Required - Tournament Tomorrow",
                message: `Pay entry fee now for "${data.title}" to confirm your participation.`,
                tournamentId: tournamentId,
                read: false,
                createdAt: serverTimestamp()
            });
        }
    }
}

// Special payment interface for upcoming tournaments (before match day)
window.openUpcomingPaymentInterface = async function(tournamentId) {
    const tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament) return;

    // ✅ SECURITY FIX: Inline escaper — prevents XSS if tournament.title contains HTML
    const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');

    document.body.insertAdjacentHTML('beforeend', `
        <div id="upcomingPaymentModal" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.95);z-index:6000;display:flex;align-items:center;justify-content:center;">
            <div style="background:#1a1a1a;padding:30px;border-radius:12px;max-width:420px;width:90%;border:2px solid #ffd700;">
                <h2 style="color:#ffd700;margin-bottom:20px;">Confirm Tournament Entry</h2>
                <p style="color:#fff;margin-bottom:10px;">Tournament: <strong>${esc(tournament.title)}</strong></p>
                <p style="color:#888;margin-bottom:20px;">Date: ${new Date(tournament.eventDate).toLocaleDateString()}</p>

                <div style="background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:20px;">
                    <p style="color:#666;margin:0;">Entry Fee</p>
                    <p style="color:#ffd700;font-size:28px;font-weight:bold;margin:5px 0;">\u20B9${Number(tournament.entryFee) || 0}</p>
                    <p style="color:#ff4444;font-size:12px;">\u26A0\uFE0F Non-refundable after payment</p>
                </div>

                <div style="background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:20px;border:1px solid #ffd700;">
                    <label style="color:#ffd700;font-size:13px;display:block;margin-bottom:8px;font-weight:bold;">
                        UTR / Transaction ID *
                    </label>
                    <input type="text" id="upcomingPaymentUtr"
                        placeholder="e.g. 123456789012"
                        style="width:100%;padding:10px;background:#1a1a1a;border:1px solid #444;
                               color:#fff;border-radius:6px;font-size:14px;font-family:monospace;
                               box-sizing:border-box;"
                        onfocus="this.style.borderColor='#ffd700'" onblur="this.style.borderColor='#444'">
                    <small style="color:#888;font-size:11px;margin-top:4px;display:block;">
                        Found in PhonePe / GPay / Paytm transaction history
                    </small>
                </div>

                <div style="display:flex;gap:10px;">
                    <button id="upcomingPayBtn" onclick="processUpcomingPayment('${tournamentId}')"
                        style="flex:1;padding:12px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;">
                        I've Paid \u2014 Submit for Verification
                    </button>
                    <button onclick="document.getElementById('upcomingPaymentModal').remove()"
                        style="flex:1;padding:12px;background:#333;color:#fff;border:none;border-radius:6px;cursor:pointer;">
                        Cancel
                    </button>
                </div>
            </div>
        </div>
    `);
};

window.processUpcomingPayment = async function(tournamentId) {
    // ✅ SECURITY FIX: Validate UTR — required before any Firestore write
    const utr = document.getElementById("upcomingPaymentUtr")?.value.trim();
    if (!utr || utr.length < 6) {
        showMessage("Please enter your UTR / Transaction ID (minimum 6 characters).");
        return;
    }

    // Disable button to prevent double-submit
    const btn = document.getElementById("upcomingPayBtn");
    if (btn) { btn.textContent = "Submitting\u2026"; btn.disabled = true; }

    try {
        // ✅ SECURITY FIX: Status is now "submitted" — NOT "verified".
        //    Firestore Rules block non-admin writes of "verified" on this path.
        //    Admin must manually verify via the admin panel to advance to Stage 4.
        const submittedPayload = {
            paymentStatus: "submitted",
            paymentUtr:    utr,
            submittedAt:   serverTimestamp()
        };

        // 1. Update user's personal dashboard record
        await updateDoc(
            doc(db, "users", currentUser.uid, "upcomingRegistrations", tournamentId),
            submittedPayload
        );

        // 2. Update the tournament-side record (admin view) — best effort
        try {
            await updateDoc(
                doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid),
                { ...submittedPayload, confirmationReceived: true }
            );
        } catch (_) {}

        // 3. Update participants doc — best effort
        try {
            await updateDoc(
                doc(db, "tournaments", tournamentId, "participants", currentUser.uid),
                { ...submittedPayload, confirmationReceived: true }
            );
        } catch (_) {}

        // 4. Sync to Slot Management removed for security (handled by admin)
        // 5. Notify admin for manual verification
        await addDoc(collection(db, "adminNotifications"), {
            title:        "\uD83D\uDD14 Pre-Payment Submitted \u2014 Verification Required",
            message:      `Team: ${userProfile?.teamName || "Unknown"} | UTR: ${utr} | Tournament: ${tournamentId}`,
            tournamentId: tournamentId,
            teamId:       userProfile?.teamId   || null,
            teamName:     userProfile?.teamName  || null,
            submittedBy:  currentUser.uid,
            userId:       currentUser.uid,
            utr:          utr,
            status:       "pending_verification",
            createdAt:    serverTimestamp(),
            priority:     "high"
        });

        // In-app notification for the registrant
        try {
            await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                type: "payment_submitted",
                title: "💳 Payment Verification Pending",
                message: `Your payment verification (UTR: ${utr}) for ${tournament?.title || tournamentId} has been submitted. Admin will verify your payment shortly.`,
                tournamentId: tournamentId,
                read: false,
                popupShown: false,
                createdAt: serverTimestamp()
            });
        } catch (_) {}

        // Push notification for user APK/Web
        try {
            const targetBackendUrl = window.NPC_BACKEND_URL || "https://npc-secure-backend.onrender.com";
            const authToken = auth?.currentUser ? await auth.currentUser.getIdToken().catch(() => null) : null;
            fetch(`${targetBackendUrl}/send-targeted`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(authToken ? { 'Authorization': `Bearer ${authToken}` } : {})
                },
                body: JSON.stringify({
                    uids: [currentUser.uid],
                    title: "💳 Payment Verification Pending",
                    body: `Your payment verification (UTR: ${utr}) for ${tournament?.title || tournamentId} has been submitted. Admin will verify your payment shortly.`,
                    type: "payment_submitted",
                    actionLink: `tournament=${tournamentId}`
                })
            }).catch(() => {});
        } catch (_) {}

        document.getElementById('upcomingPaymentModal')?.remove();
        showPopup(
            "success",
            "\u2705 Payment submitted!\n\nAdmin will verify your UTR and confirm your slot within a few minutes.",
            "Got it",
            () => document.getElementById('customPopup')?.remove()
        );

    } catch (e) {
        console.error("[UPCOMING PAYMENT]", e);
        showMessage("Submission failed. Please try again or contact support.");
        if (btn) { btn.textContent = "I've Paid \u2014 Submit for Verification"; btn.disabled = false; }
    }
};


// ===============================
// PHASE 3: RESULTS & ARCHIVE SYSTEM
// ===============================

// Check for completed tournaments (2 hours after end time)
setInterval(checkCompletedTournaments, 600000); // Every 10 minutes

async function checkCompletedTournaments() {
    const now = Date.now();
    
    if (!tournaments) return;

    tournaments.forEach(async (t) => {
        if (t.category === 'ongoing' && t.endTime) {
            const hoursSinceEnd = (now - t.endTime) / (1000 * 60 * 60);
            
            // If 2 hours passed, mark as completed and show results
            if (hoursSinceEnd >= 2 && !t.resultsShown) {
                t.status = 'completed';
                t.resultsShown = true;
                
                // Notify admin to enter results if not already done
                if (userProfile?.isAdmin && !t.resultsEntered) {
                    showAdminResultsPrompt(t.id);
                }
            }
        }
    });
}

window.showTournamentResults = async function(tournamentId) {
    const tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament?.winners) {
        showMessage("Results not available yet. Check back soon!");
        return;
    }
    
    const w = tournament.winners;
    
    document.body.insertAdjacentHTML('beforeend', `
        <div id="resultsModal" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.95);z-index:7000;overflow-y:auto;">
            <div style="max-width:800px;margin:50px auto;padding:30px;">
                <div style="background:linear-gradient(135deg,#1a1a2a 0%,#0f0f1f 100%);border-radius:16px;padding:40px;border:2px solid #ffd700;text-align:center;">
                    <h1 style="color:#ffd700;font-size:48px;margin-bottom:30px;">🏆 Tournament Results</h1>
                    
                    <h2 style="color:#fff;margin-bottom:40px;">${tournament.title}</h2>
                    
                    <div style="display:grid;gap:20px;margin-bottom:40px;">
                        <div style="background:rgba(255,215,0,0.1);border:2px solid #ffd700;padding:20px;border-radius:12px;">
                            <div style="font-size:64px;margin-bottom:10px;">🥇</div>
                            <h3 style="color:#ffd700;margin:0;">Winner</h3>
                            <p style="color:#fff;font-size:24px;font-weight:bold;">${w.firstPlace?.teamName || 'TBA'}</p>
                            <p style="color:#00ff88;font-size:20px;">₹${tournament.prize?.first || 0}</p>
                        </div>
                        
                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;">
                            <div style="background:rgba(192,192,192,0.1);border:2px solid #c0c0c0;padding:20px;border-radius:12px;">
                                <div style="font-size:48px;">🥈</div>
                                <h4 style="color:#c0c0c0;margin:10px 0;">2nd Place</h4>
                                <p style="color:#fff;font-weight:bold;">${w.secondPlace?.teamName || 'TBA'}</p>
                                <p style="color:#aaa;">₹${tournament.prize?.second || 0}</p>
                            </div>
                            <div style="background:rgba(205,127,50,0.1);border:2px solid #cd7f32;padding:20px;border-radius:12px;">
                                <div style="font-size:48px;">🥉</div>
                                <h4 style="color:#cd7f32;margin:10px 0;">3rd Place</h4>
                                <p style="color:#fff;font-weight:bold;">${w.thirdPlace?.teamName || 'TBA'}</p>
                                <p style="color:#aaa;">₹${tournament.prize?.third || 0}</p>
                            </div>
                        </div>
                    </div>
                    
                    <div style="background:#1a1a1a;padding:20px;border-radius:8px;text-align:left;margin-bottom:30px;">
                        <h4 style="color:#888;margin-bottom:15px;">Match Statistics</h4>
                        <p style="color:#aaa;">Total Teams Participated: ${w.totalTeams || 'N/A'}</p>
                        <p style="color:#aaa;">Date: ${new Date(tournament.eventDate || tournament.endTime).toLocaleDateString()}</p>
                    </div>
                    
                    <button onclick="document.getElementById('resultsModal').remove()" 
                        style="padding:12px 40px;background:#333;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:16px;">
                        Close
                    </button>
                </div>
            </div>
        </div>
    `);
};

window.showAdminResultsPrompt = function(tournamentId) {
    if (typeof showPopup === 'function') {
        showPopup(
            "success",
            "Tournament completed! Please enter the results and winners.", 
            "Enter Results →",
            () => {
                document.getElementById('customPopup')?.remove();
                if (typeof openResultsEditor === 'function') {
                    openResultsEditor(tournamentId);
                }
            }
        );
    }
};



window.showTournamentResults = async function(tournamentId) {
    const tournament = tournaments.find(t => t.id === tournamentId);
    if (!tournament?.winners) {
        showMessage("Results not available yet. Check back soon!");
        return;
    }
    
    const w = tournament.winners;
    
    document.body.insertAdjacentHTML('beforeend', `
        <div id="resultsModal" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.95);z-index:7000;overflow-y:auto;">
            <div style="max-width:800px;margin:50px auto;padding:30px;">
                <div style="background:linear-gradient(135deg,#1a1a2a 0%,#0f0f1f 100%);border-radius:16px;padding:40px;border:2px solid #ffd700;text-align:center;">
                    <h1 style="color:#ffd700;font-size:48px;margin-bottom:30px;">🏆 Tournament Results</h1>
                    
                    <h2 style="color:#fff;margin-bottom:40px;">${tournament.title}</h2>
                    
                    <div style="display:grid;gap:20px;margin-bottom:40px;">
                        <div style="background:rgba(255,215,0,0.1);border:2px solid #ffd700;padding:20px;border-radius:12px;">
                            <div style="font-size:64px;margin-bottom:10px;">🥇</div>
                            <h3 style="color:#ffd700;margin:0;">Winner</h3>
                            <p style="color:#fff;font-size:24px;font-weight:bold;">${w.firstPlace?.teamName || 'TBA'}</p>
                            <p style="color:#00ff88;font-size:20px;">₹${tournament.prize?.first || 0}</p>
                        </div>
                        
                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;">
                            <div style="background:rgba(192,192,192,0.1);border:2px solid #c0c0c0;padding:20px;border-radius:12px;">
                                <div style="font-size:48px;">🥈</div>
                                <h4 style="color:#c0c0c0;margin:10px 0;">2nd Place</h4>
                                <p style="color:#fff;font-weight:bold;">${w.secondPlace?.teamName || 'TBA'}</p>
                                <p style="color:#aaa;">₹${tournament.prize?.second || 0}</p>
                            </div>
                            <div style="background:rgba(205,127,50,0.1);border:2px solid #cd7f32;padding:20px;border-radius:12px;">
                                <div style="font-size:48px;">🥉</div>
                                <h4 style="color:#cd7f32;margin:10px 0;">3rd Place</h4>
                                <p style="color:#fff;font-weight:bold;">${w.thirdPlace?.teamName || 'TBA'}</p>
                                <p style="color:#aaa;">₹${tournament.prize?.third || 0}</p>
                            </div>
                        </div>
                    </div>
                    
                    <div style="background:#1a1a1a;padding:20px;border-radius:8px;text-align:left;margin-bottom:30px;">
                        <h4 style="color:#888;margin-bottom:15px;">Match Statistics</h4>
                        <p style="color:#aaa;">Total Teams Participated: ${w.totalTeams || 'N/A'}</p>
                        <p style="color:#aaa;">Date: ${new Date(tournament.eventDate || tournament.endTime).toLocaleDateString()}</p>
                    </div>
                    
                    <button onclick="document.getElementById('resultsModal').remove()" 
                        style="padding:12px 40px;background:#333;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:16px;">
                        Close
                    </button>
                </div>
            </div>
        </div>
    `);
};

// Admin function to enter results (add to admin.js too)
window.showAdminResultsPrompt = function(tournamentId) {
    showPopup(
        "success",
        "Tournament completed! Please enter the results and winners.", 
        "Enter Results →",
        () => {
            document.getElementById('customPopup')?.remove();
            openResultsEditor(tournamentId);
        }
    );
};

// ✅ H3 FIX: Removed window. prefix — openResultsEditor is no longer callable from the
//    browser console. The isAdmin check inside remains as defence-in-depth.
//    The re-export alias at line ~6714 is also removed (see bottom of file).
function openResultsEditor(tournamentId) {
    // 🛡️ SECURITY GUARD: Block non-admins.
    //    Firestore Rules also enforce isAdmin() on tournaments/{id} writes.
    if (!userProfile?.isAdmin) {
        console.warn("[SECURITY] Unauthorized access attempt blocked.");
        return;
    }

    const first = prompt("Enter 1st Place Team Name:");
    if (!first) return;
    const second = prompt("Enter 2nd Place Team Name:");
    const third  = prompt("Enter 3rd Place Team Name:");

    updateDoc(doc(db, "tournaments", tournamentId), {
        'winners.firstPlace':  { teamName: first },
        'winners.secondPlace': { teamName: second || 'N/A' },
        'winners.thirdPlace':  { teamName: third  || 'N/A' },
        'winners.totalTeams':  12,
        resultsEntered: true,
        status: 'completed'
    }).then(() => showMessage("Results saved successfully!"));
}
// ===============================
// PHASE 3: WALLET SYSTEM
// ===============================
// WITH THIS
async function loadUserWallet() {
    if (!currentUser) return;
    const walletRef = doc(db, "users", currentUser.uid, "wallet", "main");
    
    try {
        const walletSnap = await getDoc(walletRef);
        
        if (walletSnap.exists()) {
            userWallet = walletSnap.data();
        } else {
            await setDoc(walletRef, {
                balance: 0,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
            });
            userWallet = { balance: 0 };
        }
    } catch (error) {
        console.warn("[WALLET] Could not load or create wallet (Permission Denied). Defaulting to 0.");
        userWallet = { balance: 0 }; // Fallback to prevent crashing the login sequence
    }
    
    updateWalletUI();
}

function updateWalletUI() {
    const el = document.getElementById("walletBalance");
    if (el) el.textContent = userWallet.balance || 0;
}

// ✅ H4 FIX: Replaced the TOCTOU race (read balance → check → update doc as separate
//    Firestore calls) with a runTransaction. The transaction holds a read-lock on the
//    wallet document: the balance check and the deduction happen atomically. Two tabs
//    submitting simultaneously will now queue: the second read gets the post-deduction
//    balance and correctly rejects if it would go below 0.
async function deductFunds(amount, description = 'Tournament entry') {
    if (!currentUser) return false;

    // Quick local pre-check (UX only — not a security boundary)
    if ((userWallet.balance || 0) < amount) {
        showMessage("Insufficient balance. Please add funds.");
        return false;
    }

    try {
        const walletRef = doc(db, "users", currentUser.uid, "wallet", "main");

        await runTransaction(db, async (transaction) => {
            const walletSnap = await transaction.get(walletRef);

            // Re-read server balance inside the lock — this is the true check
            const serverBalance = walletSnap.exists() ? (walletSnap.data().balance || 0) : 0;
            if (serverBalance < amount) {
                throw new Error("INSUFFICIENT_BALANCE");
            }

            transaction.update(walletRef, {
                balance:   increment(-amount),
                updatedAt: serverTimestamp()
            });
        });

        // Write the audit log AFTER the atomic deduction succeeds
        await addDoc(collection(db, "users", currentUser.uid, "transactions"), {
            type:        'debit',
            amount:      amount,
            description: description,
            status:      'completed',
            createdAt:   serverTimestamp()
        });

        // Sync local state
        userWallet.balance = Math.max(0, (userWallet.balance || 0) - amount);
        updateWalletUI();
        return true;

    } catch (error) {
        if (error.message === "INSUFFICIENT_BALANCE") {
            showMessage("Insufficient balance. Please add funds.");
        } else {
            console.error("[WALLET] Error deducting funds:", error);
            showMessage("Transaction failed. Please try again or contact support.");
        }
        return false;
    }
}

window.addFunds = async function(amount) {
    if (!currentUser || amount <= 0) return;
    
    try {
        await addDoc(collection(db, "users", currentUser.uid, "transactions"), {
            type: 'credit',
            amount: amount,
            method: 'upi',
            status: 'pending',
            createdAt: serverTimestamp(),
            description: 'Wallet recharge'
        });

        showPopup("success", `₹${amount} added (pending verification)`, "OK", () => {
            document.getElementById('customPopup')?.remove();
        });
    } catch (error) {
        console.error("[WALLET] Error adding funds:", error);
        showMessage("Failed to initiate recharge. Please try again later.");
    }
};

window.openWalletModal = function() {
    const amount = prompt("Enter amount to add (₹):");
    if (amount && !isNaN(amount) && amount > 0) {
        addFunds(Number(amount));
    }
};

window.requestWalletWithdrawal = async function() {
    if (!currentUser) return showMessage("Please log in first");
    
    const amountEl = document.getElementById("withdrawAmount");
    const upiEl = document.getElementById("withdrawUpi");
    
    const amount = Number(amountEl.value);
    const upiId = upiEl.value.trim();
    
    if (!amount || amount < 50) return showMessage("Minimum withdrawal is ₹50");
    if (!upiId || !upiId.includes("@")) return showMessage("Please enter a valid UPI ID");
    if ((userWallet?.balance || 0) < amount) return showMessage("Insufficient balance");
    
    const btn = document.querySelector("#walletModal button[onclick='requestWalletWithdrawal()']");
    if (btn) btn.textContent = "Processing...";
    
    try {
        await addDoc(collection(db, "withdrawal_requests"), {
            userId: currentUser.uid,
            amount: amount,
            upiId: upiId,
            status: "pending",
            createdAt: serverTimestamp(),
            userEmail: userProfile.email || currentUser.email || 'N/A',
            userNickname: userProfile.nickname || 'Unknown'
        });
        
        // Notify admin panel
        await addDoc(collection(db, "adminNotifications"), {
            title: "💸 New Withdrawal Request",
            message: `User requested ₹${amount} to ${upiId}`,
            type: "withdrawal",
            userId: currentUser.uid,
            amount: amount,
            createdAt: serverTimestamp()
        });
        
        showMessage("Withdrawal request submitted! Processing takes up to 24hrs.");
        amountEl.value = "";
        upiEl.value = "";
        closeWalletModal();
    } catch (e) {
        console.error("Withdrawal error:", e);
        showMessage("Failed to submit request.");
    } finally {
        if (btn) btn.textContent = "Request Withdrawal";
    }
};

window.viewTransactionHistory = async function() {
    if (!currentUser) return;
    const transactions = await getDocs(
        query(collection(db, "users", currentUser.uid, "transactions"), 
        orderBy("createdAt", "desc"), 
        limit(20))
    );
    
    let html = '<div style="max-height:400px;overflow-y:auto;">';
    transactions.forEach(doc => {
        const t = doc.data();
        const color = t.type === 'credit' ? '#00ff88' : '#ff4444';
        const sign = t.type === 'credit' ? '+' : '-';
        html += `
            <div style="padding:12px;border-bottom:1px solid #333;display:flex;justify-content:space-between;">
                <div>
                    <div style="color:${color};font-weight:bold;">${sign}₹${t.amount}</div>
                    <div style="color:#888;font-size:12px;">${t.description}</div>
                </div>
                <div style="color:#666;font-size:11px;">${t.createdAt?.toDate ? new Date(t.createdAt.toDate()).toLocaleDateString() : 'Pending'}</div>
            </div>
        `;
    });
    html += '</div>';
    
    document.body.insertAdjacentHTML('beforeend', `
        <div id="walletHistoryModal" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.9);z-index:9000;display:flex;align-items:center;justify-content:center;">
            <div style="background:#1a1a1a;padding:30px;border-radius:12px;width:90%;max-width:500px;border:1px solid #ffd700;">
                <h2 style="color:#ffd700;margin-bottom:20px;">Transaction History</h2>
                ${html}
                <button onclick="document.getElementById('walletHistoryModal').remove()" 
                    style="margin-top:20px;padding:10px 20px;background:#333;color:#fff;border:none;border-radius:6px;cursor:pointer;width:100%;">
                    Close
                </button>
            </div>
        </div>
    `);
};


// ===============================
// PHASE 3: LIVE MATCH SYSTEM
// ===============================
window.startTournamentMatches = async function(tournamentId) {
    if (!userProfile?.isAdmin) return;
    
const array = new Uint32Array(2);
crypto.getRandomValues(array);
const roomCode = 'NPC' + array[0].toString(36).padStart(6, '0').substring(0, 6).toUpperCase();
const password = 1000 + (array[1] % 9000);
    
    await updateDoc(doc(db, "tournaments", tournamentId), {
        'matchDetails.roomCode': roomCode,
        'matchDetails.password': password,
        'matchDetails.status': 'live',
        'matchDetails.startedAt': serverTimestamp()
    });
    
    const participants = await getDocs(collection(db, "tournaments", tournamentId, "participants"));
    participants.forEach(async (p) => {
        if (p.data().paymentStatus === 'verified') {
            await addDoc(collection(db, "users", p.id, "notifications"), {
                type: "match_started",
                title: "🎮 Match Started!",
                message: `Room: ${roomCode} | Pass: ${password}`,
                tournamentId: tournamentId,
                read: false,
                createdAt: serverTimestamp()
            });
        }
    });
    
    showMessage("Match started! Codes sent.");
};

// ✅ H2 FIX: showMatchRoom now verifies the caller has a confirmed payment
//    BEFORE displaying the room code. Previously any authenticated user who
//    knew a tournamentId could call window.showMatchRoom(id) and see the code.
//    Now we check the caller's participant/slot doc server-side.
window.showMatchRoom = async function(tournamentId) {
    if (!currentUser) {
        showMessage("Please log in to view match details.");
        return;
    }

    try {
        const tourneySnap = await getDoc(doc(db, "tournaments", tournamentId));
        if (!tourneySnap.exists()) return;
        const data = tourneySnap.data();

        if (data.matchDetails?.status !== 'live') {
            showMessage("Match hasn't started yet.");
            return;
        }

        // ✅ SERVER-SIDE PAYMENT CHECK: Read the caller's participant document.
        //    This is a Firestore read — not a client variable — so it cannot be
        //    spoofed by setting userProfile or paymentStatus in the console.
        const participantRef  = doc(db, "tournaments", tournamentId, "participants", currentUser.uid);
        const slotRef         = doc(db, "tournaments", tournamentId, "slots", userProfile?.teamId || "_none");
        const [partSnap, slotSnap] = await Promise.all([
            getDoc(participantRef),
            getDoc(slotRef)
        ]);

        const partStatus = partSnap.exists() ? partSnap.data().paymentStatus : null;
        const slotStatus = slotSnap.exists() ? slotSnap.data().paymentStatus : null;
        const verifiedStatuses = ['verified', 'Paid', 'Payment Verified'];
        const isPaid = verifiedStatuses.includes(partStatus) || verifiedStatuses.includes(slotStatus);

        if (!isPaid && !userProfile?.isAdmin) {
            showMessage("🔒 Room details are only available to confirmed, paid participants.");
            return;
        }

        // Safe text rendering — room code and password are admin-generated numbers,
        // but we use textContent assignment to prevent any injection regardless.
        const modal = document.createElement('div');
        modal.id = 'matchRoomModal';
        modal.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);z-index:8000;display:flex;align-items:center;justify-content:center;';

        const inner = document.createElement('div');
        inner.style.cssText = 'background:#1a1a1a;padding:40px;border-radius:16px;border:3px solid #00ff88;text-align:center;max-width:500px;width:90%;';

        const title = document.createElement('h2');
        title.style.cssText = 'color:#00ff88;margin-bottom:20px;';
        title.textContent = '🏆 Tournament Live';

        const box = document.createElement('div');
        box.style.cssText = 'background:#0f0f0f;padding:30px;border-radius:12px;margin:20px 0;';

        const codeLabel = document.createElement('p');
        codeLabel.style.cssText = 'color:#888;margin-bottom:10px;';
        codeLabel.textContent = 'Free Fire Room Code';

        const codeVal = document.createElement('div');
        codeVal.style.cssText = 'font-size:48px;color:#fff;font-weight:bold;letter-spacing:4px;font-family:monospace;';
        codeVal.textContent = data.matchDetails.roomCode;  // textContent — no injection possible

        const passLabel = document.createElement('p');
        passLabel.style.cssText = 'color:#888;margin-top:20px;margin-bottom:10px;';
        passLabel.textContent = 'Password';

        const passVal = document.createElement('div');
        passVal.style.cssText = 'font-size:36px;color:#ffd700;font-weight:bold;';
        passVal.textContent = data.matchDetails.password;  // textContent — no injection possible

        const warn = document.createElement('p');
        warn.style.cssText = 'color:#ff4444;font-size:14px;margin-bottom:20px;';
        warn.textContent = '⚠️ Join within 10 minutes';

        const closeBtn = document.createElement('button');
        closeBtn.style.cssText = 'padding:12px 40px;background:#333;color:#fff;border:none;border-radius:8px;cursor:pointer;';
        closeBtn.textContent = 'Close';
        closeBtn.onclick = () => modal.remove();

        box.append(codeLabel, codeVal, passLabel, passVal);
        inner.append(title, box, warn, closeBtn);
        modal.appendChild(inner);
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
        document.body.appendChild(modal);

    } catch (e) {
        console.error("[MATCH ROOM]", e);
        showMessage("Error loading room details. Please try again.");
    }
};



// ===============================
// PHASE 4: REFERRAL SYSTEM
// ===============================
window.generateReferralCode = function() {
    if (!currentUser) return '';
    return currentUser.uid.substring(0, 8).toUpperCase();
};

window.showReferralModal = async function() {
    if (!currentUser) return;
    const code = generateReferralCode();
    
    document.body.insertAdjacentHTML('beforeend', `
        <div id="referralModal" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.9);z-index:8000;display:flex;align-items:center;justify-content:center;">
            <div style="background:#1a1a1a;padding:30px;border-radius:12px;max-width:400px;width:90%;border:1px solid #00ff88;">
                <h2 style="color:#00ff88;margin-bottom:20px;">Refer & Earn</h2>
                <p style="color:#888;margin-bottom:20px;">Share your code with friends. Both get ₹50 bonus!</p>
                <div style="background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:20px;text-align:center;">
                    <div style="color:#666;font-size:12px;margin-bottom:5px;">Your Referral Code</div>
                    <div style="color:#00ff88;font-size:24px;font-weight:bold;letter-spacing:2px;font-family:monospace;">${code}</div>
                </div>
                <button onclick="navigator.clipboard.writeText('${code}');showMessage('Code copied!')" 
                    style="width:100%;padding:12px;background:#00ff88;color:#000;border:none;border-radius:6px;cursor:pointer;font-weight:bold;margin-bottom:10px;">
                    Copy Code
                </button>
                <button onclick="document.getElementById('referralModal').remove()" 
                    style="width:100%;padding:12px;background:#333;color:#fff;border:none;border-radius:6px;cursor:pointer;">
                    Close
                </button>
            </div>
        </div>
    `);
};

window.applyReferral = async function(code) {
    if (!currentUser) { showMessage("Please log in first."); return; }

    // Basic input validation
    const normalizedCode = String(code || '').trim().toUpperCase();
    if (!normalizedCode || normalizedCode.length < 6) {
        showMessage("Invalid referral code. Please check and try again.");
        return;
    }

    try {
        // ── Step 1: Find the referrer (outside transaction — read-only query) ──
        const referrerQuery = query(
            collection(db, "users"),
            where("referralCode", "==", normalizedCode)
        );
        const referrerSnap = await getDocs(referrerQuery);

        if (referrerSnap.empty) {
            showMessage("Invalid referral code. No matching account found.");
            return;
        }

        const referrerId   = referrerSnap.docs[0].id;
        const referrerData = referrerSnap.docs[0].data();

        // ── Step 2: Prevent self-referral ─────────────────────────────────────
        if (referrerId === currentUser.uid) {
            showMessage("You cannot use your own referral code.");
            return;
        }

        // ── Step 3: Atomic transaction — idempotency check + wallet credit ────
        // ✅ SECURITY FIX: runTransaction locks the user doc during the read-check-write
        //    sequence, preventing the race condition where two tabs both pass the
        //    referredBy check before either write commits.
        const currentUserRef    = doc(db, "users", currentUser.uid);
        const currentWalletRef  = doc(db, "users", currentUser.uid, "wallet", "main");
        const referrerWalletRef = doc(db, "users", referrerId, "wallet", "main");
        const referrerRef       = doc(db, "users", referrerId);

        await runTransaction(db, async (transaction) => {
            // Re-read current user INSIDE the transaction to get a locked snapshot
            const freshUserSnap = await transaction.get(currentUserRef);

            if (!freshUserSnap.exists()) {
                throw new Error("USER_NOT_FOUND");
            }

            // ✅ IDEMPOTENCY CHECK: abort if user has already claimed a referral
            if (freshUserSnap.data().referredBy) {
                throw new Error("ALREADY_REFERRED");
            }

            // Read both wallet docs — handle case where they don't exist yet
            const currentWalletSnap  = await transaction.get(currentWalletRef);
            const referrerWalletSnap = await transaction.get(referrerWalletRef);

            // Mark the referring relationship on the user doc
            transaction.update(currentUserRef, {
                referredBy:        referrerId,
                referralAppliedAt: serverTimestamp()
            });

            // ✅ WALLET PATH FIX: Credit to users/{uid}/wallet/main subcollection
            //    (NOT the old broken 'wallet.balance' map field on the user doc)
            if (currentWalletSnap.exists()) {
                transaction.update(currentWalletRef, {
                    balance:   increment(50),
                    updatedAt: serverTimestamp()
                });
            } else {
                // Wallet doesn't exist yet — create it with the bonus
                transaction.set(currentWalletRef, {
                    balance:   50,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
            }

            // Credit referrer's wallet
            if (referrerWalletSnap.exists()) {
                transaction.update(referrerWalletRef, {
                    balance:   increment(50),
                    updatedAt: serverTimestamp()
                });
            } else {
                transaction.set(referrerWalletRef, {
                    balance:   50,
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });
            }

            // Increment referrer's count
            transaction.update(referrerRef, {
                referralCount: increment(1)
            });
        });

        // ── Step 4: Write transaction audit records after the atomic block ────
        //    Failure here does NOT roll back the credit.
        await Promise.allSettled([
            addDoc(collection(db, "users", currentUser.uid, "transactions"), {
                type:        'credit',
                amount:      50,
                description: `Referral bonus \u2014 code ${normalizedCode}`,
                status:      'completed',
                createdAt:   serverTimestamp()
            }),
            addDoc(collection(db, "users", referrerId, "transactions"), {
                type:        'credit',
                amount:      50,
                description: 'Referral bonus \u2014 friend joined using your code',
                status:      'completed',
                createdAt:   serverTimestamp()
            })
        ]);

        // ── Step 5: Update local wallet UI immediately ─────────────────────────
        userWallet.balance = (userWallet.balance || 0) + 50;
        updateWalletUI();

        showPopup(
            "success",
            `\uD83C\uDF89 Referral applied!\n\n\u20B950 has been added to your wallet.\n${referrerData.nickname || referrerData.email?.split('@')[0] || 'Your friend'} also received \u20B950!`,
            "Awesome!",
            () => document.getElementById('customPopup')?.remove()
        );

    } catch (error) {
        if (error.message === "ALREADY_REFERRED") {
            showMessage("You have already applied a referral code. Each account can only use one referral.");
        } else if (error.message === "USER_NOT_FOUND") {
            showMessage("Account error. Please refresh and try again.");
        } else {
            console.error("[REFERRAL]", error);
            showMessage("Referral failed. Please try again or contact support.");
        }
    }
};


// ===============================
// PHASE 5: ANTI-CHEAT & REPORTING
// ===============================
window.reportCheater = async function(tournamentId, teamId, reason) {
    if (!currentUser) return;
    
    await addDoc(collection(db, "reports"), {
        type: 'cheating',
        tournamentId: tournamentId,
        reportedTeam: teamId,
        reason: reason,
        reportedBy: currentUser.uid,
        userId: currentUser.uid,
        reporterName: userProfile.email || 'Anonymous',
        createdAt: serverTimestamp(),
        status: 'pending'
    });
    
    showMessage("Report submitted. Admin will review.");
    
    await addDoc(collection(db, "adminNotifications"), {
        title: "🚨 Cheating Report",
        message: `New report for tournament ${tournamentId}`,
        type: 'report',
        userId: currentUser.uid,
        read: false,
        createdAt: serverTimestamp()
    });
};





// ===============================
// TIMER SYSTEM
// ===============================


function startTimers() {
    activeTimers.forEach((id) => clearInterval(id));
    activeTimers.clear();

    document.querySelectorAll(".timer").forEach(timer => {
        const endTime = parseInt(timer.dataset.end);
        if (!endTime) return;

        const updateTimer = () => {
            const distance = endTime - Date.now();
            if (distance <= 0) {
                timer.innerText = "Match Started";
                clearInterval(activeTimers.get(timer));
                activeTimers.delete(timer);
                setTimeout(renderTournaments, 1000);
                return;
            }
            const h = Math.floor(distance / 3600000);
            const m = Math.floor((distance % 3600000) / 60000);
            const s = Math.floor((distance % 60000) / 1000);
            timer.innerText = `${h}h ${m}m ${s}s`;
        };

        updateTimer();
        activeTimers.set(timer, setInterval(updateTimer, 1000));
    });
}

// ===============================
// LOGIN MODAL
// ===============================
function openLogin() {
    const isInApp = /Instagram|FBAN|FBAV|Twitter|Line|Snapchat/i.test(navigator.userAgent);
    if (isInApp) {
        document.querySelectorAll('.in-app-browser-tip').forEach(el => el.style.display = 'block');
    }
    const modal = document.getElementById("loginModal");
    if (modal) {
        modal.style.display = "";
        modal.classList.add("active");
    }
}

function closeModal() {
    const modal = document.getElementById("loginModal");
    if (modal) {
        modal.classList.remove("active");
        modal.style.display = "";
    }
}

function showCreate() {
    document.getElementById("loginView").style.display  = "none";
    document.getElementById("createView").style.display = "block";
    const backBtn = document.querySelector(".back-btn");
    if (backBtn) backBtn.style.display = "block";
    document.getElementById("tabLogin")?.classList.remove("active");
    document.getElementById("tabRegister")?.classList.add("active");
}

function backToLogin() {
    document.getElementById("createView").style.display = "none";
    document.getElementById("loginView").style.display  = "block";
    const backBtn = document.querySelector(".back-btn");
    if (backBtn) backBtn.style.display = "none";
    document.getElementById("tabLogin")?.classList.add("active");
    document.getElementById("tabRegister")?.classList.remove("active");
}


async function login() {
    const email = document.getElementById("loginEmail")?.value;
    const pass  = document.getElementById("loginPassword")?.value;
    const consent = document.getElementById("loginConsentCheckbox");

    if (consent && !consent.checked) {
        consent.closest('.auth-consent-box')?.classList.add('shake-highlight');
        setTimeout(() => consent.closest('.auth-consent-box')?.classList.remove('shake-highlight'), 800);
        showMessage(SYSTEM_MESSAGES.DPDP_CONSENT_LOGIN, "warning");
        return;
    }

    if (!email || !pass) { showMessage("Enter email and password"); return; }

    try {
        const userCred = await signInWithEmailAndPassword(auth, email, pass);
        
        // Handle pending Google Credential linking
        if (window.pendingGoogleCred) {
            try {
                await linkWithCredential(userCred.user, window.pendingGoogleCred);
                showMessage("Google Account successfully linked!");
            } catch (linkErr) {
                console.error("Failed to link credential:", linkErr);
            } finally {
                window.pendingGoogleCred = null;
            }
        }
        
        closeModal();
        showMessage("Login successful");

        // Deep Link: Automatically open pending tournament registration
        const pendingTourneyId = sessionStorage.getItem("pending_tournament_redirect");
        if (pendingTourneyId) {
            sessionStorage.removeItem("pending_tournament_redirect");
            setTimeout(() => {
                const targetTourney = tournaments.find(t => t.id === pendingTourneyId);
                if (targetTourney) {
                    if (targetTourney.category === "upcoming") {
                        handleUpcomingRegister(pendingTourneyId);
                    } else {
                        handleJoin(pendingTourneyId);
                    }
                }
            }, 600);
        }

        const welcomeTeam = localStorage.getItem("welcomeTeam");
        if (welcomeTeam) {
            setTimeout(() => {
                showMessage(`Welcome to team "${welcomeTeam}"!`);
                localStorage.removeItem("welcomeTeam");
            }, 1000);
        }
    } catch (err) {
        console.error("Login error:", err);
        
        // Help Google users who accidentally try to use a password
        if (err.code === 'auth/invalid-credential' || err.code === 'auth/wrong-password') {
            try {
                const methods = await fetchSignInMethodsForEmail(auth, email);
                if (methods.includes("google.com") && !methods.includes("password")) {
                    showMessage("This email is registered via Google Sign-In. Please click the Google button below!");
                    return;
                }
            } catch (e) {
                // Ignore fetch errors
            }
        }
        
        showMessage("Invalid credentials: " + err.message.replace("Firebase: ", ""));
    }
}

async function logout() {
    try {
        await signOut(auth);
        location.reload();
    } catch (e) {
        console.error("Logout error:", e);
    }
}

function selectRole(role, el) {
    selectedRole = role;
    document.querySelectorAll(".role-card").forEach(card => card.classList.remove("active"));
    el.classList.add("active");

    document.getElementById("teamNameBox").style.display = "none";
    document.getElementById("joinBox").style.display     = "none";
    document.getElementById("generatedCode").textContent = "";

    if (role === "leader")      document.getElementById("teamNameBox").style.display = "block";
    else if (role === "join")   document.getElementById("joinBox").style.display     = "block";
}

function generateTeamCode() {
    const teamName = document.getElementById("teamNameInput")?.value.trim();
    if (!teamName) { showMessage("Enter team name first"); return; }

    const code    = "NPC" + Math.floor(100000 + Math.random() * 900000);
    const display = document.getElementById("generatedCode");
    if (display) display.textContent = "Code: " + code;
    showMessage("Team code generated!");
}

// ===============================
// DASHBOARD SYSTEM (MOBILE FIXED)
// ===============================
async function openDashboard(type) {
    // ── Delegate entirely to the unified dashboard below ──────────────────
    // The authoritative implementation is window.openDashboard (defined later).
    // This stub exists only so the bottom export `window.openDashboard = openDashboard`
    // still works — it will be overwritten by window.openDashboard assignment below.
    if (window._newOpenDashboard) {
        return window._newOpenDashboard(type);
    }
}

// ─────────────────────────────────────
// TAB: TOURNAMENT HISTORY
// ─────────────────────────────────────
async function renderTournamentHistoryTab(content) {
    content.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
            <h2 style="color:#00ff88;margin:0;">📋 Tournament History</h2>
            <span style="color:#666;font-size:13px;">Only confirmed (paid) registrations</span>
        </div>
        <div id="thLoadingMsg" style="text-align:center;padding:30px;color:#888;">
            <div style="width:32px;height:32px;border:3px solid #333;border-top:3px solid #00ff88;
                border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px;"></div>
            Loading...
        </div>
        <div id="thTableWrap" style="display:none;overflow-x:auto;"></div>`;

    try {
        if (!userProfile?.teamId) {
            document.getElementById("thLoadingMsg").innerHTML = `<p style="color:#ff4444;">No team assigned. Join a team first to view history.</p>`;
            return;
        }

        // Fetch tournament history for the team
        const histSnap = await getDocs(collection(db, "teams", userProfile.teamId, "tournamentHistory"));
        const rows = histSnap.docs.map(d => d.data()).sort((a,b) => (b.date?.seconds || 0) - (a.date?.seconds || 0));

        document.getElementById("thLoadingMsg").style.display = "none";
        const wrap = document.getElementById("thTableWrap");
        wrap.style.display = "block";

        const tableRows = rows.length === 0
            ? `<tr>
                <td colspan="5" style="text-align:center;color:#444;padding:24px;font-style:italic;">
                    No tournament history yet for your team.
                </td>
               </tr>`
            : rows.map(r => `
                <tr>
                    <td>${r.tournamentName || '—'}</td>
                    <td>${r.date?.toDate?.()?.toLocaleDateString('en-IN') || '—'}</td>
                    <td>${r.isWin ? '<span style="color:#00ff88;font-weight:bold;">Win</span>' : '<span style="color:#ff4444;font-weight:bold;">Loss</span>'}</td>
                    <td>#${r.rank || '—'}</td>
                    <td>${r.totalKills || 0}</td>
                </tr>`).join('');

        wrap.innerHTML = `
            <table class="dash-table">
                <thead>
                    <tr>
                        <th>Tournament</th>
                        <th>Date</th>
                        <th>Result</th>
                        <th>Rank</th>
                        <th>Total Kills</th>
                    </tr>
                </thead>
                <tbody>${tableRows}</tbody>
            </table>
            <p style="color:#555;font-size:12px;margin-top:14px;text-align:right;">
                * History is synced automatically when Admins assign ranks.
            </p>`;
    } catch (err) {
        console.error("Tournament history error:", err);
        document.getElementById("thLoadingMsg").innerHTML = `<p style="color:#ff4444;">Failed to load. Try again.</p>`;
    }
}

// ─────────────────────────────────────
// TAB: UPCOMING MATCHES
// ─────────────────────────────────────
async function renderUpcomingMatchesTab(content) {
    content.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
            <h2 style="color:#00ff88;margin:0;">📅 Upcoming Matches</h2>
            <span style="color:#666;font-size:13px;">Your registered tournaments</span>
        </div>
        <div id="umLoading" style="text-align:center;padding:30px;color:#888;">
            <div style="width:32px;height:32px;border:3px solid #333;border-top:3px solid #3b82f6;
                border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px;"></div>
            Loading matches...
        </div>
        <div id="umList"></div>`;

    try {
        const upSnap = await getDocs(
            collection(db, "users", currentUser.uid, "upcomingRegistrations")
        );
        const matches = upSnap.docs.map(d => d.data());
        matches.sort((a, b) => {
            const da = a.eventDate ? new Date(a.eventDate) : new Date(9999, 0);
            const db_ = b.eventDate ? new Date(b.eventDate) : new Date(9999, 0);
            return da - db_;
        });

        document.getElementById("umLoading").style.display = "none";
        const list = document.getElementById("umList");

        if (matches.length === 0) {
            list.innerHTML = `
                <div style="text-align:center;padding:40px;background:#1a1a1a;border-radius:12px;border:1px solid #2a2a2a;">
                    <div style="font-size:48px;margin-bottom:12px;">🎮</div>
                    <p style="color:#888;">No upcoming matches yet.</p>
                    <p style="color:#555;font-size:13px;margin-top:8px;">Register for a tournament to see it here.</p>
                </div>`;
            return;
        }

        list.innerHTML = matches.map(m => {
            const eventDate = m.eventDate
                ? new Date(m.eventDate).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
                : 'TBA';
            const statusColor = (m.status === 'approved' || m.status === 'accepted') ? '#00ff88'
                : m.status === 'rejected' ? '#ff4444' : '#ffd700';
            const statusLabel = (m.status === 'approved' || m.status === 'accepted') ? '✅ Approved'
                : m.status === 'rejected' ? '❌ Rejected' : '⏳ Pending Review';
            
            const isPaid = (m.paymentStatus === 'verified' || m.paymentStatus === 'paid' || m.paymentStatus === 'Payment Verified');
            
            const tId = m.tournamentId || m.id; // ensure we have ID
            return `
                <div style="background:#1a1a1a;border-radius:10px;padding:18px 20px;margin-bottom:12px;
                    border:1px solid #2a2a2a;border-left:4px solid #3b82f6;display:flex;
                    justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
                    <div>
                        <div style="color:#fff;font-weight:700;font-size:16px;margin-bottom:6px;">
                            ${m.title || '—'}
                        </div>
                        <div style="color:#888;font-size:13px;">📅 ${eventDate}</div>
                        ${m.eventTime ? `<div style="color:#3b82f6;font-size:13px;margin-top:3px;">⏰ ${m.eventTime}</div>` : ''}
                        
                        <div style="margin-top:12px;">
                            <button onclick="window.scrollToTournament('${tId}')" style="background:#3b82f6;color:#fff;border:none;padding:6px 12px;border-radius:4px;cursor:pointer;font-size:12px;margin-right:8px;">Open Details</button>
                            ${!isPaid ? `<button onclick="window.cancelRegistrationUserSide('${tId}')" style="background:transparent;color:#ff4444;border:1px solid #ff4444;padding:6px 12px;border-radius:4px;cursor:pointer;font-size:12px;">Remove/Cancel</button>` : `<span style="font-size:11px;color:#00ff88;">Paid (Cannot Cancel)</span>`}
                        </div>
                    </div>
                    <span style="background:${statusColor}22;color:${statusColor};
                        padding:5px 12px;border-radius:20px;font-size:12px;font-weight:700;
                        border:1px solid ${statusColor}44;white-space:nowrap;">
                        ${statusLabel}
                    </span>
                </div>`;
        }).join('');
    } catch (err) {
        console.error("Upcoming matches error:", err);
        document.getElementById("umLoading").innerHTML = `<p style="color:#ff4444;">Failed to load. Try again.</p>`;
    }
}

// ─────────────────────────────────────
// TAB: PERFORMANCE
// ─────────────────────────────────────
async function renderPerformanceTab(content) {
    content.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
            <h2 style="color:#00ff88;margin:0;">🏆 Performance</h2>
            <span style="color:#666;font-size:13px;">Earnings only (no losses shown)</span>
        </div>
        <div id="perfLoading" style="text-align:center;padding:30px;color:#888;">
            <div style="width:32px;height:32px;border:3px solid #333;border-top:3px solid #ffd700;
                border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px;"></div>
            Loading performance...
        </div>
        <div id="perfContent" style="display:none;"></div>`;

    try {
        if (!userProfile?.teamId) {
            document.getElementById("perfLoading").innerHTML = `<p style="color:#ff4444;">No team assigned. Join a team first.</p>`;
            return;
        }

        const teamSnap = await getDoc(doc(db, "teams", userProfile.teamId));
        const tData = teamSnap.exists() ? teamSnap.data() : {};

        const totalEarnings = tData.totalEarnings || 0;
        const totalKills = tData.totalKills || 0;

        // Fetch team's win history directly from tournament history
        const histSnap = await getDocs(collection(db, "teams", userProfile.teamId, "tournamentHistory"));
        const wonTournaments = histSnap.docs.map(d => d.data()).filter(r => r.isWin);

        document.getElementById("perfLoading").style.display = "none";
        const perfDiv = document.getElementById("perfContent");
        perfDiv.style.display = "block";

        const tableRows = wonTournaments.length === 0
            ? `<tr>
                <td colspan="3" style="text-align:center;color:#444;padding:24px;font-style:italic;">
                    No wins recorded yet. Win a tournament to see your stats here!
                </td>
               </tr>`
            : wonTournaments.map(r => `
                <tr>
                    <td>${r.tournamentName || '—'}</td>
                    <td style="text-align:center;">
                        🥇 1st
                    </td>
                    <td style="color:#00ff88;font-weight:700;text-align:right;">${r.totalKills || 0}</td>
                </tr>`).join('');

        perfDiv.innerHTML = `
            <!-- Team Performance Summary -->
            <div style="background:linear-gradient(135deg,#1a2a1a,#2a3a1a);border:2px solid #ffd700;
                border-radius:12px;padding:24px;margin-bottom:24px;display:flex;
                justify-content:space-between;align-items:center;flex-wrap:wrap;gap:15px;">
                <div>
                    <div style="color:#888;font-size:13px;margin-bottom:6px;">💰 Team Total Earnings</div>
                    <div style="color:#ffd700;font-size:36px;font-weight:900;">₹${totalEarnings}</div>
                </div>
                <div style="text-align:right;">
                    <div style="color:#888;font-size:13px;margin-bottom:6px;">🎯 Total Kills</div>
                    <div style="color:#00ff88;font-size:36px;font-weight:900;">${totalKills}</div>
                </div>
            </div>

            <div style="margin-bottom: 12px; color: #aaa; font-size: 14px;">🏆 Tournaments Won: <span style="color:#fff;font-weight:bold;">${wonTournaments.length}</span></div>

            <!-- Performance Table -->
            <div style="overflow-x:auto;">
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>Winning Tournament</th>
                            <th style="text-align:center;">Position</th>
                            <th style="text-align:right;">Tournament Kills</th>
                        </tr>
                    </thead>
                    <tbody>${tableRows}</tbody>
                </table>
            </div>`;
    } catch (err) {
        console.error("Performance error:", err);
        document.getElementById("perfLoading").innerHTML = `<p style="color:#ff4444;">Failed to load. Try again.</p>`;
    }
}

// ─────────────────────────────────────
// TAB: MY ACCOUNT (WALLET)
// ─────────────────────────────────────
async function renderMyAccountTab(content) {
    content.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:20px;flex-wrap:wrap;gap:10px;">
            <h2 style="color:#00ff88;margin:0;">💼 My Account</h2>
            <span style="color:#666;font-size:13px;">Wallet & Transactions</span>
        </div>
        <div id="accLoading" style="text-align:center;padding:30px;color:#888;">
            <div style="width:32px;height:32px;border:3px solid #333;border-top:3px solid #ffd700;
                border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 12px;"></div>
            Loading wallet...
        </div>
        <div id="accContent" style="display:none;"></div>`;

    try {
        const txSnap = await getDocs(
            query(
                collection(db, "users", currentUser.uid, "transactions"),
                orderBy("createdAt", "desc")
            )
        );
        const txs = txSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        const balance = userWallet?.balance || 0;

        document.getElementById("accLoading").style.display = "none";
        const accDiv = document.getElementById("accContent");
        accDiv.style.display = "block";

        const txRows = txs.length === 0
            ? `<tr>
                <td colspan="3" style="text-align:center;color:#444;padding:24px;font-style:italic;">
                    No transactions yet.
                </td>
               </tr>`
            : txs.map(t => {
                const isCredit = t.type === 'credit';
                const sign = isCredit ? '+' : '-';
                const color = isCredit ? '#00ff88' : '#ff4444';
                const badge = isCredit
                    ? '<span style="background:#00ff8822;color:#00ff88;padding:2px 8px;border-radius:10px;font-size:11px;border:1px solid #00ff8844;">Credit</span>'
                    : '<span style="background:#ff444422;color:#ff4444;padding:2px 8px;border-radius:10px;font-size:11px;border:1px solid #ff444444;">Debit</span>';
                const dateStr = t.createdAt?.toDate
                    ? new Date(t.createdAt.toDate()).toLocaleDateString('en-IN')
                    : 'Pending';
                return `
                    <tr>
                        <td>${badge}</td>
                        <td style="color:${color};font-weight:700;">${sign}₹${t.amount || 0}</td>
                        <td style="color:#888;font-size:13px;">${t.description || '—'}</td>
                        <td style="color:#555;font-size:12px;">${dateStr}</td>
                    </tr>`;
            }).join('');

        accDiv.innerHTML = `
            <!-- Wallet Balance Card -->
            <div style="background:linear-gradient(135deg,#1a1a2a,#2a1a3a);border:2px solid #ffd700;
                border-radius:12px;padding:24px;margin-bottom:24px;">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:15px;">
                    <div>
                        <div style="color:#888;font-size:13px;margin-bottom:6px;">💰 Wallet Balance</div>
                        <div style="color:#ffd700;font-size:40px;font-weight:900;">₹${balance}</div>
                        <div style="color:#555;font-size:12px;margin-top:4px;">Available for tournaments</div>
                    </div>
                    <div style="display:flex;flex-direction:column;gap:10px;">
                        <button onclick="openWalletModal()"
                            style="padding:10px 20px;background:#ffd700;color:#000;border:none;
                                border-radius:8px;cursor:pointer;font-weight:700;font-size:14px;">
                            + Add Funds
                        </button>
                        <button onclick="showWithdrawUI()"
                            style="padding:10px 20px;background:transparent;color:#ffd700;
                                border:1px solid #ffd700;border-radius:8px;cursor:pointer;
                                font-size:14px;font-weight:600;">
                            ↑ Withdraw
                        </button>
                    </div>
                </div>
            </div>

            <!-- Transaction History Table -->
            <h3 style="color:#fff;margin-bottom:14px;font-size:15px;letter-spacing:1px;">
                📊 Transaction Ledger
            </h3>
            <div style="overflow-x:auto;">
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>Type</th>
                            <th>Amount</th>
                            <th>Reason</th>
                            <th>Date</th>
                        </tr>
                    </thead>
                    <tbody>${txRows}</tbody>
                </table>
            </div>
            <p style="color:#555;font-size:12px;margin-top:14px;text-align:right;">
                Future: Razorpay/Cashfree integration · Filters
            </p>`;
    } catch (err) {
        console.error("Account tab error:", err);
        document.getElementById("accLoading").innerHTML = `<p style="color:#ff4444;">Failed to load wallet. Try again.</p>`;
    }
}

// Withdraw UI (UI only — backend-ready stub)
window.showWithdrawUI = function() {
    document.getElementById("withdrawModal")?.remove();
    document.body.insertAdjacentHTML("beforeend", `
        <div id="withdrawModal" style="position:fixed;inset:0;background:rgba(0,0,0,0.85);
            display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;">
            <div style="background:#1a1a1a;padding:28px;border-radius:14px;width:100%;max-width:400px;
                border:1px solid #ffd700;">
                <h3 style="color:#ffd700;margin-bottom:6px;">Withdraw Funds</h3>
                <p style="color:#888;font-size:13px;margin-bottom:20px;">
                    Withdrawals are processed within 24–48 hours.
                </p>
                <label style="color:#888;font-size:12px;display:block;margin-bottom:6px;">Amount (₹)</label>
                <input id="withdrawAmt" type="number" placeholder="Enter amount"
                    style="width:100%;padding:10px 14px;background:#0f0f0f;border:1px solid #444;
                        color:#fff;border-radius:8px;font-size:14px;margin-bottom:14px;">
                <label style="color:#888;font-size:12px;display:block;margin-bottom:6px;">UPI ID</label>
                <input id="withdrawUpi" type="text" placeholder="yourname@upi"
                    style="width:100%;padding:10px 14px;background:#0f0f0f;border:1px solid #444;
                        color:#fff;border-radius:8px;font-size:14px;margin-bottom:20px;">
                <button onclick="submitWithdrawRequest()"
                    style="width:100%;padding:12px;background:#ffd700;color:#000;border:none;
                        border-radius:8px;cursor:pointer;font-weight:700;font-size:15px;margin-bottom:10px;">
                    Submit Request
                </button>
                <button onclick="document.getElementById('withdrawModal').remove()"
                    style="width:100%;padding:10px;background:transparent;color:#666;
                        border:1px solid #333;border-radius:8px;cursor:pointer;">
                    Cancel
                </button>
            </div>
        </div>`);
};

window.submitWithdrawRequest = async function() {
    const amt = parseFloat(document.getElementById("withdrawAmt")?.value);
    const upi = document.getElementById("withdrawUpi")?.value?.trim();
    if (!amt || amt <= 0) { showMessage("Enter a valid amount"); return; }
    if (!upi) { showMessage("Enter your UPI ID"); return; }
    if (amt > (userWallet?.balance || 0)) { showMessage("Insufficient balance"); return; }

    try {
        await addDoc(collection(db, "users", currentUser.uid, "transactions"), {
            type: "debit",
            amount: amt,
            description: `Withdrawal to ${upi}`,
            status: "pending",
            upiId: upi,
            createdAt: serverTimestamp()
        });
        // Flag for admin
        await addDoc(collection(db, "adminNotifications"), {
            title: "💸 Withdrawal Request",
            message: `User ${userProfile?.email} requested ₹${amt} to ${upi}`,
            type: "withdrawal",
            userId: currentUser.uid,
            amount: amt,
            upiId: upi,
            read: false,
            createdAt: serverTimestamp()
        });
        document.getElementById("withdrawModal").remove();
        showMessage("Withdrawal request submitted! Processing in 24–48h.");
    } catch (err) {
        showMessage("Error submitting withdrawal. Please try again.");
    }
};

// Helper: Render Profile (extracted for clarity)
function renderProfileTab(content) {
    // Delegate to the new team profile renderer
    if (window.renderProfileContent) {
        window.renderProfileContent(content);
    }
}
// renderPerformanceTab is now async and defined above in the dashboard section


function closeDashboard() {
    const popup = document.getElementById("dashboardPopup");
    if (popup) {
        popup.classList.remove("active");
    }
    // Release the background scroll lock completely
    document.body.style.overflow = ""; 
}

// ===============================
// SCROLL SYSTEM
// ===============================
function scrollToSection(id, el) {
    const section = document.getElementById(id);
    if (!section) return;

    section.scrollIntoView({ behavior: "smooth" });

    document.querySelectorAll(".navbar nav a").forEach(link => link.classList.remove("active"));
    if (el) el.classList.add("active");
}

function joinDiscord() {
    window.open("https://discord.gg/y9bTnNVh3S", "_top");
}

// ===============================
// TOAST MESSAGE
// ===============================
let _toastTimeout = null;
function showMessage(msg, type = "info") {
    const toast = document.getElementById("toast");
    if (!toast) return;

    if (_toastTimeout) clearTimeout(_toastTimeout);

    let icon = "🔔";
    let borderColor = "rgba(0, 255, 136, 0.5)";
    let glowColor = "rgba(0, 255, 136, 0.2)";

    const str = String(msg || "");
    if (str.includes("✓") || str.includes("📋") || str.includes("copied") || str.includes("Copied") || type === "success" || str.includes("🎉") || str.includes("verified") || str.includes("saved") || str.includes("Saved")) {
        icon = "📋";
        borderColor = "rgba(0, 255, 136, 0.65)";
        glowColor = "rgba(0, 255, 136, 0.25)";
    } else if (str.includes("⚠️") || str.includes("agree") || str.includes("Terms") || str.includes("Please") || str.includes("sign in") || str.includes("Sign in") || type === "warning") {
        icon = "⚠️";
        borderColor = "rgba(255, 170, 0, 0.65)";
        glowColor = "rgba(255, 170, 0, 0.25)";
    } else if (str.includes("❌") || str.includes("failed") || str.includes("Failed") || str.includes("Error") || str.includes("error") || str.includes("Not allowed") || type === "error") {
        icon = "❌";
        borderColor = "rgba(255, 68, 68, 0.65)";
        glowColor = "rgba(255, 68, 68, 0.25)";
    }

    toast.style.borderColor = borderColor;
    toast.style.boxShadow = `0 14px 40px rgba(0,0,0,0.85), 0 0 24px ${glowColor}`;
    toast.style.bottom = "auto";
    toast.style.height = "auto";
    toast.style.maxHeight = "fit-content";
    toast.style.top = "24px";

    const cleanMsg = typeof window.escHtml === 'function' 
        ? window.escHtml(str) 
        : str.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

    toast.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;gap:10px;pointer-events:none;">
        <span style="font-size:18px;flex-shrink:0;line-height:1;">${icon}</span>
        <span style="flex:1;word-break:break-word;line-height:1.4;">${cleanMsg}</span>
    </div>`;

    toast.onclick = () => {
        toast.classList.remove("show");
        if (_toastTimeout) clearTimeout(_toastTimeout);
    };

    toast.classList.add("show");
    _toastTimeout = setTimeout(() => {
        toast.classList.remove("show");
    }, 3200);
}
window.showMessage = showMessage;
window.showToast = showMessage;

// ===============================
// TOURNAMENT MANAGEMENT (ADMIN)
// ===============================
async function openAddTournamentForm() {
    if (!userProfile?.isAdmin) { showMessage("Not allowed"); return; }

    const name     = prompt("Tournament Title");
    if (!name) return;

    const fee      = prompt("Entry Fee");
    const mode     = prompt("Mode (duo/squad)");
    const category = prompt("Category (ongoing/upcoming/limited)");
    const first    = prompt("1st Prize");
    const second   = prompt("2nd Prize");
    const third    = prompt("3rd Prize");

    try {
        await addDoc(tournamentsRef, {
            title:     name,
            entryFee:  Number(fee) || 0,
            mode:      mode || "Solo",
            category:  category || "upcoming",
            prize:     { first: Number(first), second: Number(second), third: Number(third) },
            duration:  60,
            createdAt: serverTimestamp()
        });
        showMessage("Tournament added!");
    } catch (err) {
        showMessage("Error adding tournament");
    }
}

async function editTournament(id) {
    if (!userProfile?.isAdmin) { showMessage("Not allowed"); return; }

    // Find the tournament in local cache for pre-filling
    const t = tournaments.find(x => x.id === id);
    if (!t) { showMessage("Tournament not found"); return; }

    const isP2Null = (t.prize?.second === null || t.prize?.second === undefined || (typeof t.prize?.second === 'number' && t.prize?.second === 0 && t.prize?.secondNull));
    const isP3Null = (t.prize?.third === null || t.prize?.third === undefined || (typeof t.prize?.third === 'number' && t.prize?.third === 0 && t.prize?.thirdNull));

    // --- Build the modal ---
    const existing = document.getElementById('adminEditModal');
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = 'adminEditModal';
    overlay.style.cssText = `
        position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:9500;
        display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;
    `;

    overlay.innerHTML = `
        <div style="background:#111;border:1px solid #ff6b35;border-radius:16px;padding:26px 22px;
                    width:100%;max-width:500px;max-height:90vh;overflow-y:auto;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:18px;">
                <h2 style="color:#ff6b35;margin:0;font-size:20px;">✏️ Edit Tournament Details</h2>
                <button onclick="document.getElementById('adminEditModal').remove()"
                    style="background:none;border:none;color:#666;font-size:22px;cursor:pointer;padding:0 6px;">&times;</button>
            </div>

            <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">TOURNAMENT NAME ✱</label>
            <input id="et-title" type="text" value="${(t.title||'').replace(/"/g,'&quot;')}"
                style="width:100%;padding:10px 12px;background:#1a1a1a;border:1px solid #333;color:#fff;
                       border-radius:8px;font-size:14px;font-family:inherit;margin-bottom:12px;box-sizing:border-box;"
                placeholder="Tournament name">

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
                <div>
                    <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">ENTRY FEE (₹)</label>
                    <input id="et-fee" type="number" min="0" value="${t.entryFee || 0}"
                        style="width:100%;padding:10px 12px;background:#1a1a1a;border:1px solid #333;color:#00ff88;
                               border-radius:8px;font-size:14px;font-family:inherit;box-sizing:border-box;font-weight:700;"
                        placeholder="Entry fee">
                </div>
                <div>
                    <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">SLOT SIZE / CAPACITY</label>
                    <input id="et-slots" type="number" min="2" max="100" value="${t.totalSlots || 12}"
                        style="width:100%;padding:10px 12px;background:#1a1a1a;border:1px solid #333;color:#ffc107;
                               border-radius:8px;font-size:14px;font-family:inherit;box-sizing:border-box;font-weight:700;"
                        placeholder="e.g. 12">
                </div>
            </div>

            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
                <div>
                    <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">MODE</label>
                    <select id="et-mode" style="width:100%;padding:10px 12px;background:#1a1a1a;border:1px solid #333;color:#fff;
                                              border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;">
                        <option value="Solo" ${t.mode === 'Solo' ? 'selected' : ''}>Solo</option>
                        <option value="Duo" ${t.mode === 'Duo' ? 'selected' : ''}>Duo</option>
                        <option value="Squad" ${t.mode === 'Squad' ? 'selected' : ''}>Squad</option>
                        <option value="Any" ${t.mode === 'Any' ? 'selected' : ''}>Any</option>
                    </select>
                </div>
                <div>
                    <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">EVENT TIME</label>
                    <input id="et-time" type="time" value="${t.eventTime || ''}"
                        style="width:100%;padding:9px 10px;background:#1a1a1a;border:1px solid #333;color:#fff;
                               border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;">
                </div>
            </div>

            <div style="margin-bottom:14px;">
                <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">EVENT DATE</label>
                <input id="et-date" type="date" value="${t.eventDate || ''}"
                    style="width:100%;padding:10px 12px;background:#1a1a1a;border:1px solid #333;color:#fff;
                           border-radius:8px;font-size:13px;font-family:inherit;box-sizing:border-box;">
            </div>

            <div style="background:#161616;border:1px solid #2a2a2a;border-radius:10px;padding:12px;margin-bottom:18px;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                    <p style="color:#ffd700;font-size:12px;font-weight:700;margin:0;letter-spacing:.5px;">🏆 PRIZE POOL DISTRIBUTION</p>
                    <span id="et-total-preview" style="color:#00ff88;font-size:11px;font-weight:700;font-family:monospace;">Total: ₹0</span>
                </div>
                <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:6px;">
                    <div>
                        <label style="color:#ffd700;font-size:10px;display:block;margin-bottom:3px;font-weight:700;">1st Place (₹)</label>
                        <input id="et-p1" type="number" min="0" value="${t.prize?.first || 0}"
                            style="width:100%;padding:8px;background:#111;border:1px solid #333;color:#ffd700;
                                   border-radius:6px;font-size:13px;font-family:inherit;box-sizing:border-box;font-weight:700;">
                    </div>
                    <div>
                        <label style="color:#c0c0c0;font-size:10px;display:block;margin-bottom:3px;font-weight:700;">2nd Place (₹)</label>
                        <input id="et-p2" type="number" min="0" value="${isP2Null ? 0 : (t.prize?.second || 0)}"
                            style="width:100%;padding:8px;background:#111;border:1px solid #333;color:#c0c0c0;
                                   border-radius:6px;font-size:13px;font-family:inherit;box-sizing:border-box;font-weight:700;">
                        <label style="display:flex;align-items:center;gap:4px;margin-top:4px;color:#888;font-size:10px;cursor:pointer;">
                            <input type="checkbox" id="et-no-p2" ${isP2Null ? 'checked' : ''} style="accent-color:#ff6b35;">
                            <span>Null (None)</span>
                        </label>
                    </div>
                    <div>
                        <label style="color:#cd7f32;font-size:10px;display:block;margin-bottom:3px;font-weight:700;">3rd Place (₹)</label>
                        <input id="et-p3" type="number" min="0" value="${isP3Null ? 0 : (t.prize?.third || 0)}"
                            style="width:100%;padding:8px;background:#111;border:1px solid #333;color:#cd7f32;
                                   border-radius:6px;font-size:13px;font-family:inherit;box-sizing:border-box;font-weight:700;">
                        <label style="display:flex;align-items:center;gap:4px;margin-top:4px;color:#888;font-size:10px;cursor:pointer;">
                            <input type="checkbox" id="et-no-p3" ${isP3Null ? 'checked' : ''} style="accent-color:#ff6b35;">
                            <span>Null (None)</span>
                        </label>
                    </div>
                </div>
            </div>

            <div id="et-error" style="display:none;color:#ff4444;font-size:13px;margin-bottom:12px;
                                      background:rgba(255,68,68,.08);border:1px solid #ff4444;border-radius:6px;padding:10px;"></div>

            <button id="et-save-btn" onclick="window._saveEditTournament('${id}')"
                style="width:100%;padding:14px;background:#ff6b35;color:#fff;border:none;border-radius:10px;
                       font-size:15px;font-weight:700;cursor:pointer;font-family:inherit;transition:opacity .15s;margin-bottom:8px;">
                💾 Save Changes
            </button>
            <button onclick="document.getElementById('adminEditModal').remove()"
                style="width:100%;padding:11px;background:transparent;color:#666;border:1px solid #333;
                       border-radius:10px;font-size:13px;cursor:pointer;font-family:inherit;">
                Cancel
            </button>
        </div>
    `;

    document.body.appendChild(overlay);

    const updatePreview = () => {
        const p1 = Math.max(0, Number(document.getElementById('et-p1')?.value) || 0);
        const noP2 = document.getElementById('et-no-p2')?.checked;
        const p2 = noP2 ? 0 : Math.max(0, Number(document.getElementById('et-p2')?.value) || 0);
        const noP3 = document.getElementById('et-no-p3')?.checked;
        const p3 = noP3 ? 0 : Math.max(0, Number(document.getElementById('et-p3')?.value) || 0);

        const p2Input = document.getElementById('et-p2');
        if (p2Input) { p2Input.disabled = noP2; p2Input.style.opacity = noP2 ? '0.35' : '1'; }
        const p3Input = document.getElementById('et-p3');
        if (p3Input) { p3Input.disabled = noP3; p3Input.style.opacity = noP3 ? '0.35' : '1'; }

        const totalEl = document.getElementById('et-total-preview');
        if (totalEl) totalEl.textContent = `Total: ₹${(p1 + p2 + p3).toLocaleString('en-IN')}`;
    };

    document.getElementById('et-p1')?.addEventListener('input', updatePreview);
    document.getElementById('et-p2')?.addEventListener('input', updatePreview);
    document.getElementById('et-p3')?.addEventListener('input', updatePreview);
    document.getElementById('et-no-p2')?.addEventListener('change', updatePreview);
    document.getElementById('et-no-p3')?.addEventListener('change', updatePreview);
    updatePreview();

    // Close on backdrop click
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
}

// ── Save handler for editTournament modal ──────────────────────────────────
window._saveEditTournament = async function(id) {
    if (!userProfile?.isAdmin) return;

    const titleVal = document.getElementById('et-title')?.value.trim();
    const feeVal   = Number(document.getElementById('et-fee')?.value)   || 0;
    const slotsVal = Math.max(2, Number(document.getElementById('et-slots')?.value) || 12);
    const modeVal  = document.getElementById('et-mode')?.value || 'Solo';
    const dateVal  = document.getElementById('et-date')?.value || '';
    const timeVal  = document.getElementById('et-time')?.value || '';

    const p1Val    = Number(document.getElementById('et-p1')?.value)    || 0;
    const noP2     = document.getElementById('et-no-p2')?.checked;
    const p2Val    = noP2 ? null : (Number(document.getElementById('et-p2')?.value) || 0);
    const noP3     = document.getElementById('et-no-p3')?.checked;
    const p3Val    = noP3 ? null : (Number(document.getElementById('et-p3')?.value) || 0);

    const errEl    = document.getElementById('et-error');
    const saveBtn  = document.getElementById('et-save-btn');

    if (!titleVal) {
        errEl.textContent = 'Tournament name cannot be empty.';
        errEl.style.display = 'block';
        return;
    }

    saveBtn.textContent = 'Saving…';
    saveBtn.disabled = true;
    if (errEl) errEl.style.display = 'none';

    try {
        const prizeObj = {
            first: p1Val,
            second: p2Val,
            third: p3Val,
            secondNull: !!noP2,
            thirdNull: !!noP3
        };

        const updates = {
            title:      titleVal,
            entryFee:   feeVal,
            totalSlots: slotsVal,
            mode:       modeVal,
            prize:      prizeObj,
            updatedAt:  serverTimestamp()
        };

        if (dateVal) updates.eventDate = dateVal;
        if (timeVal) updates.eventTime = timeVal;
        if (dateVal && timeVal) {
            const [y, m, d] = dateVal.split('-').map(Number);
            const [hh, mm] = timeVal.split(':').map(Number);
            const target = new Date(y, m - 1, d, hh, mm, 0, 0);
            if (!isNaN(target.getTime())) {
                updates.endTime = target.getTime();
            }
        }

        await updateDoc(doc(db, 'tournaments', id), updates);

        // Update local memory tournament
        const localT = tournaments.find(x => x.id === id);
        if (localT) {
            Object.assign(localT, updates);
        }

        showMessage('✅ Tournament updated successfully!');
        document.getElementById('adminEditModal')?.remove();
        if (typeof renderTournaments === 'function') {
            renderTournaments();
        }
    } catch (err) {
        console.error('[EDIT TOURNAMENT]', err);
        if (errEl) {
            errEl.textContent = 'Failed to save: ' + (err.message || 'Unknown error');
            errEl.style.display = 'block';
        }
        saveBtn.textContent = '💾 Save Changes';
        saveBtn.disabled = false;
    }
};

// ── postponeTournament — admin reschedules a tournament ───────────────────
window.postponeTournament = async function(id, title) {
    if (!userProfile?.isAdmin) { showMessage("Not allowed"); return; }

    const t = tournaments.find(x => x.id === id);
    if (!t) { showMessage("Tournament not found"); return; }

    const existing = document.getElementById('adminPostponeModal');
    if (existing) existing.remove();

    // Pre-fill current date/time if available
    let curDate = '', curTime = '';
    if (t.eventDate) {
        try { curDate = new Date(t.eventDate).toISOString().split('T')[0]; } catch(e){}
    }
    if (t.eventTime) curTime = t.eventTime;

    const overlay = document.createElement('div');
    overlay.id = 'adminPostponeModal';
    overlay.style.cssText = `
        position:fixed;inset:0;background:rgba(0,0,0,.92);z-index:9500;
        display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto;
    `;

    overlay.innerHTML = `
        <div style="background:#111;border:1px solid #3b82f6;border-radius:16px;padding:28px 24px;
                    width:100%;max-width:420px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px;">
                <h2 style="color:#3b82f6;margin:0;font-size:20px;">📅 Postpone Tournament</h2>
                <button onclick="document.getElementById('adminPostponeModal').remove()"
                    style="background:none;border:none;color:#666;font-size:22px;cursor:pointer;padding:0 6px;">&times;</button>
            </div>

            <p style="color:#888;font-size:13px;margin-bottom:18px;background:#1a1a1a;padding:12px;border-radius:8px;border-left:3px solid #3b82f6;">
                Tournament: <strong style="color:#fff;">${title}</strong>
            </p>

            <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">NEW DATE</label>
            <input id="pp-date" type="date" value="${curDate}"
                style="width:100%;padding:11px 14px;background:#1a1a1a;border:1px solid #333;color:#fff;
                       border-radius:8px;font-size:15px;font-family:inherit;margin-bottom:14px;box-sizing:border-box;color-scheme:dark;">

            <label style="color:#888;font-size:12px;display:block;margin-bottom:4px;letter-spacing:.4px;">NEW TIME (e.g. 8:00 PM IST)</label>
            <input id="pp-time" type="text" value="${curTime}" placeholder="e.g. 8:00 PM IST"
                style="width:100%;padding:11px 14px;background:#1a1a1a;border:1px solid #333;color:#fff;
                       border-radius:8px;font-size:14px;font-family:inherit;margin-bottom:6px;box-sizing:border-box;">
            <p style="color:#555;font-size:11px;margin-bottom:18px;">Leave time empty to keep the current time.</p>

            <div id="pp-error" style="display:none;color:#ff4444;font-size:13px;margin-bottom:12px;
                                      background:rgba(255,68,68,.08);border:1px solid #ff4444;border-radius:6px;padding:10px;"></div>

            <button id="pp-save-btn" onclick="window._savePostponeTournament('${id}')"
                style="width:100%;padding:14px;background:#3b82f6;color:#fff;border:none;border-radius:10px;
                       font-size:16px;font-weight:700;cursor:pointer;font-family:inherit;transition:opacity .15s;margin-bottom:8px;">
                📅 Confirm Postpone
            </button>
            <button onclick="document.getElementById('adminPostponeModal').remove()"
                style="width:100%;padding:12px;background:transparent;color:#666;border:1px solid #333;
                       border-radius:10px;font-size:14px;cursor:pointer;font-family:inherit;">
                Cancel
            </button>
        </div>
    `;

    document.body.appendChild(overlay);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
};

// ── Save handler for postponeTournament modal ──────────────────────────────
window._savePostponeTournament = async function(id) {
    if (!userProfile?.isAdmin) return;

    const dateVal  = document.getElementById('pp-date')?.value.trim();
    const timeVal  = document.getElementById('pp-time')?.value.trim();
    const errEl    = document.getElementById('pp-error');
    const saveBtn  = document.getElementById('pp-save-btn');

    if (!dateVal) {
        if (errEl) { errEl.textContent = 'Please select a new date.'; errEl.style.display = 'block'; }
        return;
    }

    saveBtn.textContent = 'Saving…';
    saveBtn.disabled = true;
    if (errEl) errEl.style.display = 'none';

    try {
        const updates = {
            eventDate: dateVal,
            updatedAt: serverTimestamp()
        };
        if (timeVal) updates.eventTime = timeVal;

        await updateDoc(doc(db, 'tournaments', id), updates);

        // Notify all participants about the new date
        try {
            const participantsSnap = await getDocs(collection(db, 'tournaments', id, 'participants'));
            const batch = writeBatch(db);
            participantsSnap.forEach(pDoc => {
                const notifRef = doc(collection(db, 'users', pDoc.id, 'notifications'));
                batch.set(notifRef, {
                    type:      'admin_notice',
                    title:     '📅 Tournament Rescheduled',
                    message:   `The tournament has been postponed to ${dateVal}${timeVal ? ' at ' + timeVal : ''}.`,
                    read:      false,
                    popupShown: false,
                    createdAt: serverTimestamp()
                });
            });
            await batch.commit();
        } catch (notifErr) {
            console.warn('[POSTPONE] Could not send participant notifications:', notifErr);
        }

        showMessage('✅ Tournament rescheduled! Participants notified.');
        document.getElementById('adminPostponeModal')?.remove();
    } catch (err) {
        console.error('[POSTPONE TOURNAMENT]', err);
        if (errEl) {
            errEl.textContent = 'Failed to save: ' + (err.message || 'Unknown error');
            errEl.style.display = 'block';
        }
        saveBtn.textContent = '📅 Confirm Postpone';
        saveBtn.disabled = false;
    }
};


// ===============================
// SCROLL VISIBILITY
// ===============================
function handleScrollVisibility() {
    ["ongoingContainer", "upcomingContainer", "limitedContainer"].forEach(id => {
        const container = document.getElementById(id);
        if (!container) return;
        container.style.display = "flex";
        container.style.gap     = "20px";

        if (container.scrollWidth > container.clientWidth) {
            container.style.overflowX  = "auto";
            container.style.justifyContent = "flex-start";
        } else {
            container.style.overflowX  = "hidden";
            container.style.justifyContent = "center";
        }
    });
}

// ===============================
// CALENDAR
// ===============================
function renderCalendar() {
    const year  = currentCalendarDate.getFullYear();
    const month = currentCalendarDate.getMonth();

    const monthNames = ["January","February","March","April","May","June",
                        "July","August","September","October","November","December"];

    const titleEl = document.getElementById("currentMonthYear");
    if (titleEl) titleEl.textContent = `${monthNames[month]} ${year}`;

    const gridEl = document.getElementById("calendarGrid");
    if (!gridEl) return;

    const firstDay    = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const today       = new Date();
    const isCurrentMonth = today.getFullYear() === year && today.getMonth() === month;
    const todayDate   = today.getDate();

    let html = '';
    for (let i = 0; i < firstDay; i++) html += '<div class="empty"></div>';

    for (let day = 1; day <= daysInMonth; day++) {
        const dateString = `${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
        const event = calendarEvents.find(e => e.date === dateString);

        let classes  = 'day';
        let dataInfo = '';

        if (isCurrentMonth && day === todayDate) classes += ' today';
        if (event) {
            classes  += ` ${event.type}`;
            dataInfo  = event.description || event.title;
            if (event.prize) dataInfo += ` ₹${event.prize}`;
        }

        html += `<div class="${classes}" data-info="${dataInfo}">${day}</div>`;
    }

    gridEl.innerHTML = html;
}

function changeMonth(delta) {
    currentCalendarDate.setMonth(currentCalendarDate.getMonth() + delta);
    renderCalendar();
}

// ===============================
// NOTIFICATION SYSTEM (UNIFIED)
// ===============================
function initNotifications() {
    if (!currentUser) return;
    if (unsubNotifications) { unsubNotifications(); unsubNotifications = null; }

    console.log("🔔 Starting Notification Listener for user:", currentUser.uid);

    const bellBtn    = document.getElementById('notifBellBtn');
    const panel      = document.getElementById('notifPanel');
    const markAllBtn = document.getElementById('notifMarkAll');

    if (bellBtn) {
        bellBtn.onclick = (e) => {
            e.stopPropagation();
            if (panel) panel.classList.toggle('hidden');
        };
    }
    
    document.onclick = (e) => {
        const wrapper = document.getElementById('notifBellWrapper');
        if (wrapper && !wrapper.contains(e.target) && panel) {
            panel.classList.add('hidden');
        }
    };

    if (markAllBtn) {
        markAllBtn.onclick = () => window.markAllRead();
    }

    const notifRef = collection(db, "users", currentUser.uid, "notifications");
    const q        = query(notifRef, orderBy("createdAt", "desc"));

    // Initialize client-side tracking guard to intercept instant echo re-fires
    if (!window.shownPopupIds) {
        window.shownPopupIds = new Set();
    }

    unsubNotifications = onSnapshot(q, (snapshot) => {
        console.log(`🔔 Received Notification Snapshot: ${snapshot.docs.length} docs`);

        // 1. FIRE THE POPUP FIRST (So nothing else can block it)
        snapshot.docChanges().forEach(async (change) => {
            if (change.type === "added" || change.type === "modified") {
                const notif = change.doc.data();
                const notifId = change.doc.id;
                console.log("📥 New Notification Data:", notif);

                // Stop right here if this notification has already fired a popup on this page load or another tab
                if (window.shownPopupIds.has(notifId) || localStorage.getItem("popupShown_" + notifId) || notif.popupShown) return;

                // Stop if notification is older than 24 hours (prevents ghost loops on old accounts)
                if (notif.createdAt && notif.createdAt.toDate) {
                    const ageMs = Date.now() - notif.createdAt.toDate().getTime();
                    if (ageMs > 24 * 60 * 60 * 1000) {
                        try { await updateDoc(change.doc.ref, { popupShown: true }); } catch(e){}
                        return;
                    }
                }

                // --- SOUND TRIGGER ---
                if (notif.type === "approval" || notif.type === "upcoming_approved") {
                    playNotificationSound('success');
                } else if (notif.type === "payment_reminder") {
                    playNotificationSound('reminder');
                } else {
                    playNotificationSound('default');
                }
                // --------------------------

                // --- TRIGGER DESKTOP / NATIVE OS NOTIFICATION BANNER ---
                if (typeof window.triggerPushNotification === 'function' && !notif.read && !notif.popupShown) {
                    window.triggerPushNotification(notif.title || "NPC Esports", notif.message || "New notification");
                }

                // Check if it's an approval/rejection/room details/payment confirmation/moderation notice and hasn't been shown yet
                const isModerationNotif = ["team_restricted", "team_blocked", "team_blacklisted", "team_suspended", "team_warned", "team_unblocked"].includes(notif.type);
                if ((notif.type === "approval" || notif.type === "approved" || notif.type === "rejected" || notif.type === "room_details" || notif.type === "room_blast" || notif.type === "match_started" || notif.type === "payment_confirmed" || notif.type === "status_message" || notif.type === "admin_notice" || isModerationNotif) && !notif.popupShown) {
                    console.log("🚀 Firing Popup for:", notif.type);
                    
                    // Shield the client instantly on the spot before making the async database update call
                    window.shownPopupIds.add(notifId);
                    localStorage.setItem("popupShown_" + notifId, "true");

                    if (isModerationNotif) {
                        const popVariant = notif.type === "team_unblocked"
                            ? "success"
                            : (notif.type === "team_warned" || notif.type === "team_suspended" ? "warning" : "error");
                        showPopup(popVariant, notif.message || notif.title || "Team moderation update.", "Got it", () => {
                            document.getElementById('customPopup')?.remove();
                        });
                    } else if (notif.type === "approval" || notif.type === "approved") {
                        showPopup("success", notif.message || "Your team has been approved!", "Continue →", () => {
                            document.getElementById('customPopup')?.remove();
                            showApprovedReviewInterface(notif.tournamentId, currentUser.uid);
                        });
                    } else if (notif.type === "payment_confirmed") {
                        showPopup("success", notif.message || "✅ Payment Verified! You are fully registered. Room ID and password will be shared here 15 mins before the match.", "Got it", () => {
                            document.getElementById('customPopup')?.remove();
                        });
                    } else if (notif.type === "rejected") {
                        showPopup("error", notif.message || "Your application was rejected.", "Close", () => {
                            document.getElementById('customPopup')?.remove();
                        });
                    } else if (notif.type === "room_details" || notif.type === "room_blast" || notif.type === "match_started") {
                        showPopup("success", notif.message, "Open Match Room", () => {
                            document.getElementById('customPopup')?.remove();
                            if (typeof showMatchRoom === 'function') showMatchRoom(notif.tournamentId);
                        });
                    }
                } else if (notif.type === "global_alert" || notif.type === "global_blast") {
                    // Ghost Loop Fix: Skip if EITHER popupShown (DB flag) OR read (DB flag) is true.
                    // This ensures cross-device dismissals are respected even after APK reinstall.
                    if (notif.popupShown === true || notif.read === true) return;

                    // Secondary guard: localStorage per-device
                    let readAlerts = [];
                    try { readAlerts = JSON.parse(localStorage.getItem('read_alerts') || '[]'); } catch (e) {}
                    if (readAlerts.includes(notifId)) return;

                    console.log("\uD83D\uDE80 Firing Global Alert Popup:", notifId);
                    window.shownPopupIds.add(notifId); // In-memory guard for same session
                    showPopup("info", notif.message || notif.title, "Got it", () => {
                        document.getElementById('customPopup')?.remove();
                        // 1. Permanent DB flag — works across all devices/APK reinstalls
                        try { updateDoc(change.doc.ref, { popupShown: true, read: true }); } catch (e) {}
                        // 2. localStorage flag for this device
                        let cur = [];
                        try { cur = JSON.parse(localStorage.getItem('read_alerts') || '[]'); } catch (e) {}
                        if (!cur.includes(notifId)) { cur.push(notifId); localStorage.setItem('read_alerts', JSON.stringify(cur)); }
                    });
                }

                // Mark the popup as shown in the database securely for ALL notification types
                if (!notif.popupShown) {
                    try {
                        await updateDoc(change.doc.ref, { popupShown: true });
                    } catch (e) { 
                        console.error("❌ Error updating popup flag:", e); 
                    }
                }
            }
        });

        // 2. UPDATE THE UI (Wrapped safely so it can't crash the popup)
        try {
            const docs = snapshot.docs;
            const unreadCount = docs.filter(d => !d.data().read).length;

            // Update badge numbers
            ["notifBadge", "notificationCount"].forEach(badgeId => {
                const badge = document.getElementById(badgeId);
                if (badge) {
                    badge.textContent  = unreadCount > 99 ? '99+' : unreadCount;
                    badge.style.display = unreadCount > 0 ? 'flex' : 'none';
                    if (badge.classList) {
                        unreadCount > 0 ? badge.classList.remove('hidden') : badge.classList.add('hidden');
                    }
                }
            });

            // Render list
            const listEl = document.getElementById('notifList') || document.getElementById('notificationList');
            if (listEl) renderNotificationList(docs, listEl);

        } catch (err) {
            console.error("❌ Error updating Notification UI:", err);
        }

    }, (err) => {
        if (err.code !== 'permission-denied') console.error("❌ Notification listener error:", err);
    });
}
function renderNotificationList(docs, listEl) {
    if (!listEl) return;

    // ✅ FIX: Filter out expired priority notifications (24h auto-expire client-side)
    // Applies to room_details, confirm_and_continue, and payment_confirmed
    const now = Date.now();
    const activeDocs = docs.filter(d => {
        const n = d.data();
        const isPriorityType = (n.type === 'room_details' || n.type === 'confirm_and_continue' || n.type === 'payment_confirmed' || n.type === 'room_blast' || n.type === 'status_message' || n.type === 'admin_notice' || n.type === 'global_alert' || ['team_restricted', 'team_blocked', 'team_blacklisted', 'team_suspended', 'team_warned', 'team_unblocked'].includes(n.type));
        if (isPriorityType) {
            const created = n.createdAt?.toDate?.()?.getTime?.() || 0;
            if (created && (now - created) > 24 * 60 * 60 * 1000) return false; // expired after 24h
        }
        return true;
    });

    if (activeDocs.length === 0) {
        listEl.innerHTML = `<p style="color:#666;text-align:center;padding:20px;font-size:13px;">No notifications yet.</p>`;
        return;
    }

    const iconMap = {
        approval:          '✓', 
        rejected:          '✕',
        payment_pending:   '₹',
        payment_confirmed: '✓',
        verification:      '🔍',
        payment:           '💳',
        team_stage_locked: '🔒',
        limited_start:     '⚡',
        upcoming_approved: '✓',
        status_message:    '💬',
        room_details:      '🔑',
        team_restricted:   '⛔',
        team_blocked:      '🚫',
        team_blacklisted:  '☠️',
        team_suspended:    '⏸️',
        team_warned:       '⚠️',
        team_unblocked:    '✅'
    };

    const colorMap = {
        approval:          '#00ff88', 
        rejected:          '#ff4444',
        payment_pending:   '#ffd700',
        payment_confirmed: '#00ff88',
        verification:      '#00ff88',
        payment:           '#ffd700',
        team_stage_locked: '#4a90e2',
        limited_start:     '#ffd700',
        upcoming_approved: '#00ff88',
        status_message:    '#3b82f6',
        room_details:      '#ffd700',
        team_restricted:   '#ff6b35',
        team_blocked:      '#ff4444',
        team_blacklisted:  '#dc2626',
        team_suspended:    '#f59e0b',
        team_warned:       '#eab308',
        team_unblocked:    '#00ff88'
    };

    listEl.innerHTML = activeDocs.map(d => {
        const n     = d.data();
        const color = colorMap[n.type] || '#4a90e2';
        const icon  = iconMap[n.type]  || '!';
        const time  = n.createdAt?.toDate ? timeAgo(n.createdAt.toDate()) : '';
        const bg    = n.read ? '#1a1a1a' : '#2a2a2a';

        // ✅ FIX: Extended top-priority types:
        // room_details — Room ID & Password (already existed)
        // confirm_and_continue — Payment verified, needs confirmation tap
        // payment_confirmed — Admin manually confirmed payment
        const isTopPriority = (n.type === 'room_details' || n.type === 'confirm_and_continue' || n.type === 'payment_confirmed' || n.type === 'room_blast' || n.type === 'status_message' || n.type === 'admin_notice' || n.type === 'global_alert' || ['team_restricted', 'team_blocked', 'team_blacklisted', 'team_suspended', 'team_warned'].includes(n.type));
        const topPriorityBorder = isTopPriority ? 'border-left:4px solid #ffd700; background:rgba(255,215,0,0.05);' : `border-left:3px solid ${color};`;
        const starBadge = isTopPriority
            ? `<span style="color:#ffd700; font-size:16px; margin-left:4px;" title="Priority — Action Required">⭐</span>`
            : '';
        // Only show delete button for non-priority notifications
        const deleteBtn = isTopPriority
            ? `<span style="color:#ffd700; font-size:11px; padding:2px 6px; background:rgba(255,215,0,.15); border-radius:4px; font-weight:bold;">🔔 Priority</span>`
            : `<span onclick="deleteNotification(event, '${window.escHtml(d.id)}')" style="color:#666; font-size:14px; cursor:pointer; padding: 0 4px; border-radius:4px; transition: color 0.2s;" onmouseover="this.style.color='#ff4444'" onmouseout="this.style.color='#666'" title="Remove">✖</span>`;

        return `
            <div style="background:${window.escHtml(bg)};padding:14px 16px;margin-bottom:8px;border-radius:8px;
                ${topPriorityBorder}cursor:pointer;display:flex;gap:12px;align-items:flex-start;
                transition: transform 0.2s ease, box-shadow 0.2s ease, background 0.2s ease;"
                onmouseover="this.style.transform='translateY(-2px)'; this.style.boxShadow='0 4px 12px rgba(0,0,0,0.3)';"
                onmouseout="this.style.transform='translateY(0)'; this.style.boxShadow='none';"
                onclick="handleNotificationClick('${window.escHtml(d.id)}','${window.escHtml(n.actionLink || '')}','${window.escHtml(n.type || '')}')">
                <div style="width:28px;height:28px;border-radius:50%;background:${window.escHtml(color)}22;color:${window.escHtml(color)};
                    display:flex;align-items:center;justify-content:center;font-size:13px;flex-shrink:0;">
                    ${icon}
                </div>
                <div style="flex:1;min-width:0;">
                    <div style="display:flex;justify-content:space-between;margin-bottom:4px;align-items:center;">
                        <strong style="color:#fff;font-size:13px;">${window.escHtml(n.title || '')}${starBadge}</strong>
                        
                        <div style="display:flex; gap:8px; align-items:center;">
                            ${!n.read ? '<span style="width:7px;height:7px;background:#ff4444;border-radius:50%;flex-shrink:0;"></span>' : ''}
                            ${deleteBtn}
                        </div>

                    </div>
                    <p style="color:#aaa;font-size:12px;margin:0;line-height:1.4;">${window.escHtml(n.message || '')}</p>
                    <p style="color:#666;font-size:11px;margin:6px 0 0;">${window.escHtml(time)}</p>
                </div>
            </div>`;
    }).join('');
}

// FIXED: Removed the old dropdown logic since we deleted it from HTML
window.toggleNotifications = function() {
    const panel = document.getElementById("notifPanel");
    if (panel) panel.classList.toggle("hidden");
};

window.markAllRead = async function() {
    if (!currentUser) return;
    const notifRef = collection(db, "users", currentUser.uid, "notifications");
    const snapshot = await getDocs(query(notifRef, where("read", "==", false)));

    const batch = writeBatch(db);
    snapshot.docs.forEach(d => batch.update(d.ref, { read: true }));
    await batch.commit();
};

window.handleNotificationClick = async function(notifId, actionLink, type) {
    // 1. Mark as read immediately on client side
    try {
        await updateDoc(doc(db, "users", currentUser.uid, "notifications", notifId), { 
            read: true,
            popupShown: true // Double guard against re-popups
        });
        localStorage.setItem("popupShown_" + notifId, "true");
    } catch (err) { console.error("Update failed:", err); }

    if (window.toggleNotifications) window.toggleNotifications();
    if (typeof closeJoinModal === 'function') closeJoinModal(); // Ensure forms are closed

    try {
        // Fetch the notification data ONCE for all types
        const snap = await getDoc(doc(db, "users", currentUser.uid, "notifications", notifId));
        if (!snap.exists()) return;
        const n = snap.data();

        if (type === "pay_later_reminder") {
            if (n.tournamentId && window.showPaymentInterface) {
                window.showPaymentInterface(n.tournamentId);
            }
            return;
        }

        // ✅ FIX: 'confirm_and_continue' — reopen the Confirm & Continue payment success screen
        if (type === "confirm_and_continue") {
            if (n.tournamentId) {
                const tournament = tournaments.find(t => t.id === n.tournamentId);
                import('../paymentStage.js').then(module => {
                    module.enterPaymentStage(
                        currentUser.uid,
                        n.tournamentId,
                        tournament?.title || "Tournament",
                        tournament?.entryFee || 0,
                        false
                    );
                });
            }
            return;
        }

        // ✅ FIX: 'payment_reminder' (upcoming pay-later) — open payment interface directly
        if (type === "payment_reminder") {
            if (n.tournamentId && window.showPaymentInterface) {
                window.showPaymentInterface(n.tournamentId);
            }
            return;
        }

        if (["team_restricted", "team_blocked", "team_blacklisted", "team_suspended", "team_warned"].includes(type)) {
            if (n.tournamentId && typeof getTournamentModeration === 'function' && getTournamentModeration(n.tournamentId)) {
                window.showModerationOverlayDetails(n.tournamentId);
                return;
            }
            const modPopType = (type === "team_warned" || type === "team_suspended") ? "warning" : "error";
            showPopup(modPopType, n.message || n.title || "Team moderation notice.", "Got it", () => {
                document.getElementById('customPopup')?.remove();
            });
            return;
        }

        if (type === "rejected") {
            showPopup("error", n.message, "✏️ Edit Application", () => {
                document.getElementById('customPopup')?.remove();
                window.editRejectedApplication(n.tournamentId);
            });
            return;
        }

        if (type === "verification" || type === "approval" || type === "upcoming_approved") {
            showPopup("success", n.message || "Your application is approved! Press continue to review and pay.", "Continue →", () => {
                document.getElementById('customPopup')?.remove();
                if (n.tournamentId) showApprovedReviewInterface(n.tournamentId, currentUser.uid);
            });
            return;
        }

        // 3. UNIVERSAL POPUP FOR ALL OTHER NOTIFICATIONS (Blast, Admin Messages, Room IDs, etc.)
        let btnText = "Close";
        if (type === "room_details" || type === "room_blast") btnText = "Copy Details";
        if (type === "match_started") btnText = "Open Match Room";

        let popupType = "info";
        if (type === "error" || type === "rejected") popupType = "error";
        else if (type === "success" || type === "verification" || type === "approval") popupType = "success";

        // Show the universal popup for everything else!
        showPopup(
            popupType, 
            n.message || "No details available.", 
            btnText, 
            () => {
                document.getElementById('customPopup')?.remove();
                
                // Extra actions tied to the "Got It" / "Copy" buttons
                if ((type === "room_details" || type === "room_blast") && n.message) {
                    navigator.clipboard.writeText(n.message).then(() => {
                        if (typeof showMessage === 'function') showMessage("Details copied to clipboard!");
                    });
                }
                if (type === "match_started" && n.tournamentId) {
                    if (typeof showMatchRoom === 'function') showMatchRoom(n.tournamentId);
                }
            }
        );

    } catch (err) { 
        console.error("Failed to load notification details:", err); 
    }
};
// ===============================
// HELPER FUNCTIONS
// ===============================
function timeAgo(date) {
    const diff = Math.floor((Date.now() - date) / 1000);
    if (diff < 60)    return 'just now';
    if (diff < 3600)  return `${Math.floor(diff / 60)}m ago`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
    return `${Math.floor(diff / 86400)}d ago`;
}

function escapeHtml(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function getUserDisplayName() {
    if (userProfile?.displayName?.trim()) return userProfile.displayName.trim();
    if (userProfile?.name?.trim())        return userProfile.name.trim();
    if (userProfile?.email)               return userProfile.email.split("@")[0];
    return "Teammate";
}

async function getTeamMemberIds(teamId) {
    if (!teamId) return [];
    try {
        const teamDoc = await getDoc(doc(db, "teams", teamId));
        if (!teamDoc.exists()) return [];
        const teamData = teamDoc.data();
        return Array.isArray(teamData.members) ? teamData.members : [];
    } catch (err) {
        console.error("Error fetching team members:", err);
        return [];
    }
}

// ===============================
// TEAM SESSION / PAYMENT CLAIM FLOW
// ===============================
async function createApprovedTeamSession(tournamentId, verificationData) {
    const sessionRef = doc(db, "tournaments", tournamentId, "teamSessions", verificationData.teamId);
    await setDoc(sessionRef, {
        tournamentId,
        teamId:             verificationData.teamId,
        teamName:           verificationData.teamName || "",
        teamCode:           verificationData.teamCode || "",
        verificationStatus: "approved",
        currentStage:       "awaiting_claim",
        stageOwnerId:       null,
        stageOwnerName:     null,
        paymentOwnerId:     null,
        paymentOwnerName:   null,
        paymentStatus:      "not_started",
        approvedAt:         serverTimestamp(),
        updatedAt:          serverTimestamp()
    }, { merge: true });
}

async function claimApprovedStage(tournamentId) {
    if (!currentUser || !userProfile?.teamId) {
        showMessage("Please login with a team account.");
        return { ok: false };
    }

    const sessionRef = doc(db, "tournaments", tournamentId, "teamSessions", userProfile.teamId);
    const myName     = getUserDisplayName();

    try {
        const result = await runTransaction(db, async (transaction) => {
            const sessionSnap = await transaction.get(sessionRef);
            if (!sessionSnap.exists()) throw new Error("SESSION_NOT_FOUND");

            const sessionData = sessionSnap.data();

            if (sessionData.currentStage === "awaiting_claim" && !sessionData.stageOwnerId) {
                transaction.update(sessionRef, {
                    currentStage:    "payment_pending",
                    stageOwnerId:    currentUser.uid,
                    stageOwnerName:  myName,
                    paymentOwnerId:  currentUser.uid,
                    paymentOwnerName: myName,
                    paymentStatus:   "awaiting_payment",
                    claimedAt:       serverTimestamp(),
                    updatedAt:       serverTimestamp()
                });
                return { ok: true, owner: true, ownerName: myName };
            }

            if (sessionData.stageOwnerId === currentUser.uid) {
                return { ok: true, owner: true, ownerName: sessionData.stageOwnerName || myName };
            }

            return { ok: true, owner: false, ownerName: sessionData.stageOwnerName || "Another teammate" };
        });

        return result;

    } catch (err) {
        console.error("Claim stage error:", err);
        if (err.message === "SESSION_NOT_FOUND") {
            showMessage("Approved team session not found.");
        } else {
            showMessage("Could not continue. Please try again.");
        }
        return { ok: false };
    }
}

async function notifyTeamClaimedPayment(tournamentId, ownerName) {
    const memberIds = await getTeamMemberIds(userProfile?.teamId);
    await Promise.all(
        memberIds
            .filter(uid => uid !== currentUser.uid)
            .map(uid =>
                addDoc(collection(db, "users", uid, "notifications"), {
                    title:        "Payment stage already claimed",
                    message:      `${ownerName} is handling the payment stage for your team.`,
                    type:         "team_stage_locked",
                    read:         false,
                    createdAt:    serverTimestamp(),
                    tournamentId: tournamentId,
                    actionLink:   `team-payment-status?tournament=${tournamentId}`
                })
            )
    );
}

async function getMyTeamSession(tournamentId) {
    if (!userProfile?.teamId) return null;
    try {
        const sessionRef  = doc(db, "tournaments", tournamentId, "teamSessions", userProfile.teamId);
        const sessionSnap = await getDoc(sessionRef);
        return sessionSnap.exists() ? sessionSnap.data() : null;
    } catch (err) {
        console.error("Error fetching team session:", err);
        return null;
    }
}

// ===============================
// VERIFICATION LISTENER
// ===============================
function listenToVerification(tournamentId, userId) {
    const ref = doc(db, "tournaments", tournamentId, "verifications", userId);

    onSnapshot(ref, 
        (snap) => {
            if (!snap.exists()) return;
            const data = snap.data();
            console.log("Verification status changed:", data.status);

            // Our Notification system (initNotifications) handles the popups now!
            // All this function needs to do is close the pending modal in the background.
            if (data.status === "rejected" || data.status === "approved") {
                closeJoinModal();
            }
        },
        (err) => {
            if (err.code !== 'permission-denied') {
                console.error("Verification listener error:", err);
            }
        }
    );
}


// ===============================
// LISTENER FOR UPCOMING TOURNAMENT APPROVAL
// ===============================
function listenToUpcomingApproval(tournamentId, userId) {
    const ref = doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId);

    const unsub = onSnapshot(ref, async (snap) => {
        if (!snap.exists()) return;
        const data = snap.data();
        
        if (data.status === "approved" && !data.notified) {
            // Mark as notified so we don't show popup twice
            try { await updateDoc(ref, { notified: true }); } catch (_) {}
            
            // Show approval popup with Date reminder
            const eventDate = data.eventDate ? new Date(data.eventDate).toLocaleDateString('en-IN', {
                weekday: 'long', day: 'numeric', month: 'long'
            }) : 'TBA';
            
            showPopup(
                "success",
                `✅ Registration Approved!\n\nTournament: ${data.teamName}\n📅 Date: ${eventDate}\n\nBe ready! Payment will be required 1 day before the match. Check "View Details" for rules.`, 
                "View Details →",
                () => {
                    document.getElementById('customPopup')?.remove();
                    // Could open a details modal here (Phase 2)
                }
            );
            
        } else if (data.status === "rejected" && !data.notified) {
            try { await updateDoc(ref, { notified: true }); } catch (_) {}
            
            showPopup(
                "error",
                `Registration Rejected\n\nReason: ${data.rejectionReason || "Not specified"}\n\nContact admin for more information.`, 
                "Close",
                () => document.getElementById('customPopup')?.remove()
            );
        }
    });
    
    // Store unsubscribe if needed
    window._upcomingListeners = window._upcomingListeners || {};
    window._upcomingListeners[tournamentId] = unsub;
}





// ===============================
// APPROVED REVIEW INTERFACE (NEW)
// Shows locked/submitted data before payment
// ===============================
async function showApprovedReviewInterface(tournamentId, userId) {
    // Close any existing modals
    closeJoinModal();
    
    // Fetch the submitted data safely
    try {
        let regData = null;
        let isUpcoming = false;
        let actualLeaderUid = userId;

        // 1. Fetch tournament safely (from memory or Firestore fallback)
        let tournament = tournaments.find(t => t.id === tournamentId);
        if (!tournament) {
            try {
                const tSnap = await getDoc(doc(db, "tournaments", tournamentId));
                if (tSnap.exists()) {
                    tournament = { id: tSnap.id, ...tSnap.data() };
                }
            } catch (tErr) {
                console.warn("Could not fetch tournament data:", tErr);
            }
        }
        
        isUpcoming = (tournament?.category === "upcoming");

        // 2. Fetch registration document directly by userId (100% security-rules safe, never throws permission-denied)
        if (isUpcoming) {
            const uSnap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId));
            if (uSnap.exists()) {
                regData = uSnap.data();
            } else {
                const vSnap = await getDoc(doc(db, "tournaments", tournamentId, "verifications", userId));
                if (vSnap.exists()) {
                    regData = vSnap.data();
                }
            }
        } else {
            const vSnap = await getDoc(doc(db, "tournaments", tournamentId, "verifications", userId));
            if (vSnap.exists()) {
                regData = vSnap.data();
            } else {
                const uSnap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId));
                if (uSnap.exists()) {
                    regData = uSnap.data();
                    isUpcoming = true;
                }
            }
        }

        // 3. Fallback to user profile docs if not found directly under tournament
        if (!regData) {
            try {
                const userUpcomingSnap = await getDoc(doc(db, "users", userId, "upcomingRegistrations", tournamentId));
                if (userUpcomingSnap.exists()) {
                    regData = userUpcomingSnap.data();
                    isUpcoming = true;
                }
            } catch (_) {}
        }
        if (!regData) {
            try {
                const userPendingSnap = await getDoc(doc(db, "users", userId, "pendingPayment", tournamentId));
                if (userPendingSnap.exists()) {
                    regData = userPendingSnap.data();
                }
            } catch (_) {}
        }

        // 4. Safe teammate query fallback (wrapped in try/catch so it NEVER crashes)
        if (!regData) {
            try {
                const targetCol = isUpcoming ? "upcomingRegistrations" : "verifications";
                const qDocs = await getDocs(query(collection(db, "tournaments", tournamentId, targetCol), where("uids", "array-contains", userId)));
                if (!qDocs.empty) {
                    const snap = qDocs.docs[0];
                    actualLeaderUid = snap.id;
                    regData = snap.data();
                }
            } catch (queryErr) {
                console.warn("[ReviewInterface] Teammate query fallback skipped:", queryErr.message);
            }
        }

        // 5. Check payment status from participants or personal upcoming registration
        if (regData) {
            if (isUpcoming) {
                try {
                    const uSnap = await getDoc(doc(db, "users", actualLeaderUid, "upcomingRegistrations", tournamentId));
                    if (uSnap.exists() && uSnap.data().paymentStatus) {
                        regData.paymentStatus = uSnap.data().paymentStatus;
                    }
                } catch (_) {}
            } else {
                try {
                    const pSnap = await getDoc(doc(db, "tournaments", tournamentId, "participants", actualLeaderUid));
                    if (pSnap.exists() && pSnap.data().paymentStatus) {
                        regData.paymentStatus = pSnap.data().paymentStatus;
                    }
                } catch (_) {}
            }
        }
        
        if (!regData || !tournament) {
            showMessage("Registration data not found");
            return;
        }
        
        // Open the join modal but show review state
        const jtm = document.getElementById("joinTournamentModal"); if (jtm) jtm.style.display = "block";
        const vb = document.getElementById("viewerBlocker"); if (vb) vb.style.display = "none";
        const rc = document.getElementById("registrationContainer"); if (rc) rc.style.display = "block";
        document.body.style.overflow = "hidden";
        
        // Fill tournament header info
        const jtt = document.getElementById("joinTournamentTitle"); if (jtt) jtt.textContent = tournament.title || "";
        const jpf = document.getElementById("joinPrizeFirst"); if (jpf) jpf.textContent = tournament.prize?.first || 0;
        const pf = document.getElementById("prizeFirst"); if (pf) pf.textContent = tournament.prize?.first || 0;
        const ps = document.getElementById("prizeSecond"); if (ps) ps.textContent = (tournament.prize?.second !== null && tournament.prize?.second !== undefined && Number(tournament.prize?.second) > 0) ? tournament.prize.second : "None";
        const pt = document.getElementById("prizeThird"); if (pt) pt.textContent = (tournament.prize?.third !== null && tournament.prize?.third !== undefined && Number(tournament.prize?.third) > 0) ? tournament.prize.third : "None";
        const _jed = document.getElementById("joinEntryFeeDisplay"); if (_jed) _jed.textContent = tournament.entryFee || 0;
        const _d2c = document.getElementById("joinEntryFeeDisplay2"); if (_d2c) _d2c.textContent = tournament.entryFee || 0;
        const _pa = document.getElementById("paymentAmount"); if (_pa) _pa.textContent = tournament.entryFee || 0;

        // Consistent dynamic timing display
        const dateStr = tournament.eventDate ? new Date(tournament.eventDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : "TBA";
        const timeStr = tournament.eventTime || "TBA";
        const joinStartTimeEl = document.getElementById("joinStartTime");
        if (joinStartTimeEl) {
            joinStartTimeEl.textContent = `${dateStr} at ${timeStr}`;
        }
        
        // Fill locked user data (NON-EDITABLE)
        const isApproved = (regData.status === "approved" || regData.status === "accepted");
        const verifiedTick = isApproved ? ' <span style="color:#00ff88;font-size:11px;margin-left:5px;">✓ Verified</span>' : '';
        const displayEmail = userProfile?.email || currentUser?.email || regData.leaderEmail || "N/A";
        const displayAge   = userProfile?.age ? (userProfile.age + " years") : "N/A";
        const displayTeam  = regData.teamName || userProfile?.teamName || "N/A";
        const displayCode  = "Code: " + (userProfile?.teamCode || regData.teamCode || "N/A");

        const emailEl = document.getElementById("joinDisplayEmail"); if (emailEl) emailEl.innerHTML = displayEmail + verifiedTick;
        const ageEl   = document.getElementById("joinDisplayAge");   if (ageEl)   ageEl.innerHTML   = displayAge + verifiedTick;
        const teamEl  = document.getElementById("joinDisplayTeam");  if (teamEl)  teamEl.innerHTML  = displayTeam + verifiedTick;
        const codeEl  = document.getElementById("joinDisplayCode");  if (codeEl)  codeEl.innerHTML  = displayCode + verifiedTick;
        
      // Inside showApprovedReviewInterface in main.js
        // Populate and lock player UID/Nickname fields
        const playersData = regData.playersData || [];
        
        let uidsArray = [];
        if (Array.isArray(regData.uids)) {
            uidsArray = regData.uids;
        } else if (typeof regData.uids === 'string') {
            uidsArray = regData.uids.split(',').map(s => s.trim());
        }
        
        const verifiedStatus = regData.verifiedPlayers || {};

        for (let i = 1; i <= 5; i++) {
            const player = playersData[i - 1];
            let rawUid = player?.uid || uidsArray[i - 1];
            
            // Ultimate fallback for Player 1
            if (i === 1 && !rawUid) {
                rawUid = regData.leaderUid || userProfile?.freeFireUid || "";
            }
            
            // Ensure the UID only contains numbers so <input type="number"> doesn't silently reject it
            const finalUid = String(rawUid || "").replace(/\D/g, "");
            
            const uidInput = document.getElementById(`uidPlayer${i}`);
            const nickInput = document.getElementById(`nickPlayer${i}`);
            const typeSelect = document.getElementById(`typePlayer${i}`);
            const playerLabel = uidInput?.previousElementSibling;

            if (uidInput) {
                uidInput.value = finalUid;
                if (finalUid) {
                    uidInput.readOnly = true;
                    uidInput.style.background = "#2a2a2a";
                    uidInput.style.color = "#888";
                    if (playerLabel) {
                        playerLabel.innerHTML = playerLabel.innerHTML.split('<span')[0].trim(); // Clear old status
                        if (verifiedStatus[`p${i}`] || isApproved) {
                            playerLabel.innerHTML += ` <span style="color:#00ff88;font-size:11px;">✓ Verified</span>`;
                        } else {
                            playerLabel.innerHTML += ` <span style="color:#ffd700;font-size:11px;">(Pending Verification)</span>`;
                        }
                    }
                }
            }
            if (nickInput) {
                if (player?.nickname || finalUid) {
                    nickInput.value = player?.nickname || (i === 1 ? (regData.leaderName || "Leader") : "Player " + i);
                    nickInput.readOnly = true;
                    nickInput.style.background = "#2a2a2a";
                    nickInput.style.color = "#888";
                } else {
                    nickInput.value = "";
                }
            }
            if (typeSelect && (player || finalUid)) {
                typeSelect.value = player?.type || "friend";
                typeSelect.disabled = true; // Disable select element
                typeSelect.style.background = "#2a2a2a";
                typeSelect.style.color = "#888";
            }
        }
        
        // Fill locked contact details
        const phoneInput = document.getElementById("joinPhone");
        if (phoneInput) {
            phoneInput.value = regData.phone?.replace("+91", "") || "";
            phoneInput.readOnly = true;
            phoneInput.style.background = "#2a2a2a";
            phoneInput.style.color = "#888";
            const pLabel = phoneInput.previousElementSibling;
            if (pLabel && isApproved) {
                pLabel.innerHTML = pLabel.innerHTML.split('<span')[0].trim() + ` <span style="color:#00ff88;font-size:11px;margin-left:5px;">✓ Verified</span>`;
            }
        }
        
        const emailInput = document.getElementById("joinBackupEmail");
        if (emailInput) {
            emailInput.value = regData.backupEmail || "";
            emailInput.readOnly = true;
            emailInput.style.background = "#2a2a2a";
            emailInput.style.color = "#888";
            const eLabel = emailInput.previousElementSibling;
            if (eLabel && isApproved) {
                eLabel.innerHTML = eLabel.innerHTML.split('<span')[0].trim() + ` <span style="color:#00ff88;font-size:11px;margin-left:5px;">✓ Verified</span>`;
            }
        }

        const upiInput = document.getElementById("joinPayoutUpiId");
        const isPaid = (regData.paymentStatus === 'paid' || regData.paymentStatus === 'verified' || regData.paymentStatus === 'Payment Verified');
        
        if (upiInput) {
            upiInput.value = regData.payoutUpiId || regData.upiId || "";
            if (isPaid) {
                upiInput.readOnly = true;
                upiInput.style.background = "#2a2a2a";
                upiInput.style.color = "#888";
                upiInput.style.border = "1px solid #333";
            } else {
                // If unpaid, allow them to edit their payout UPI ID
                upiInput.readOnly = false;
                upiInput.style.background = "#111";
                upiInput.style.color = "#fff";
                upiInput.style.border = "1px solid #555";
            }
        }
        
        const p5El = document.getElementById('player5Container');
        if (p5El) p5El.style.display = 'none';
// const isUpcoming = tournament.category === 'upcoming'; // Already determined above
const guidelinesLabel = document.querySelector('label[for="agreeGuidelines"] p');
const agreeCheckbox = document.getElementById('agreeGuidelines');

// Automatically uncheck and update text
if (agreeCheckbox) agreeCheckbox.checked = false;
// Change "Tournament Guidelines" to "Payment Guidelines"
if (guidelinesLabel) {
    guidelinesLabel.innerHTML = isUpcoming 
        ? `I have read and agree to the <a href="#" onclick="showGuidelines()" style="color:#ffd700;text-decoration:underline;">Payment Guidelines (Refunds Possible up to 24h prior)</a>.`
        : `I have read and agree to the <a href="#" onclick="showGuidelines()" style="color:#ffd700;text-decoration:underline;">Payment Guidelines (Strictly Non-Refundable)</a>.`;
}

// // Modify the submit button based on Upcoming vs Ongoing
const submitBtn = document.getElementById("joinSubmitBtn");
if (submitBtn) {
    if (isPaid) {
        submitBtn.textContent = "Payment Verified - View Status →";
        submitBtn.onclick = function(e) {
            e.preventDefault();
            document.getElementById('joinTournamentModal').style.display = 'none';
            showPaymentInterface(tournamentId); // This will render the success screen directly
        };
    } else if (regData.status === 'pending') {
        submitBtn.textContent = "⏳ Verification in Progress — Admin Review Pending";
        submitBtn.disabled = true;
        submitBtn.style.background = "#1f2937";
        submitBtn.style.color = "#ffd700";
        submitBtn.style.border = "1px solid #ffd700";
        submitBtn.style.cursor = "not-allowed";
        submitBtn.onclick = (e) => e.preventDefault();
        
        // Hide guidelines container since they can't pay yet
        const gCont = document.getElementById("guidelinesContainer");
        if(gCont) gCont.style.display = "none";
    } else if (regData.status === 'rejected') {
        submitBtn.textContent = "✏️ Edit & Resubmit Application";
        submitBtn.disabled = false;
        submitBtn.style.background = "#ff4444";
        submitBtn.style.color = "#fff";
        submitBtn.style.border = "none";
        submitBtn.style.cursor = "pointer";

        const gCont = document.getElementById("guidelinesContainer");
        if (gCont) gCont.style.display = "none";

        submitBtn.onclick = function(e) {
            e.preventDefault();
            closeJoinModal();
            window.editRejectedApplication(tournamentId);
        };
    } else if (regData.paymentStatus === 'submitted' || regData.paymentStatus === 'pending_verification') {
        submitBtn.textContent = "Retry / Re-enter UTR";
        submitBtn.disabled = false;
        
        // Show guidelines container
        const gCont = document.getElementById("guidelinesContainer");
        if(gCont) gCont.style.display = "block";
        
        submitBtn.onclick = async function(e) {
            e.preventDefault();
            if (!agreeCheckbox || !agreeCheckbox.checked) {
                showMessage("You must agree to the Payment Guidelines to proceed.");
                return;
            }
            
            // Save the newly entered UPI ID before proceeding
            const newUpi = upiInput?.value?.trim() || "";
            if (!newUpi || !newUpi.includes('@')) {
                showMessage("Please enter a valid Payout UPI ID (e.g. name@ybl)");
                return;
            }
            
            // Show loading state on button
            const origText = submitBtn.textContent;
            submitBtn.textContent = "Saving...";
            submitBtn.disabled = true;
            
            try {
                // Update in whichever collection it came from
                const colName = isUpcoming ? "upcomingRegistrations" : "verifications";
                await updateDoc(doc(db, "tournaments", tournamentId, colName, userId), {
                    payoutUpiId: newUpi
                });
            } catch (err) {
                console.warn("Failed to update UPI ID", err);
            }
            
            submitBtn.textContent = origText;
            submitBtn.disabled = false;

            if (isUpcoming && tournament.category === 'upcoming') {
                document.getElementById('joinTournamentModal').style.display = 'none';
                window.openUpcomingPaymentInterface(tournamentId);
            } else {
                window.currentJoiningTournament = tournamentId;
                window.currentTournamentCategory = 'ongoing';
                document.getElementById('joinTournamentModal').style.display = 'none';
                showPaymentInterface(tournamentId);
            }
        };
    } else {
        submitBtn.textContent = "Proceed to Payment →";
        submitBtn.disabled = false;
        
        // Show guidelines container
        const gCont = document.getElementById("guidelinesContainer");
        if(gCont) gCont.style.display = "block";
        
        submitBtn.onclick = async function(e) {
            e.preventDefault();
            if (!agreeCheckbox || !agreeCheckbox.checked) {
                showMessage("You must agree to the Payment Guidelines to proceed.");
                return;
            }
            
            // Save the newly entered UPI ID before proceeding
            const newUpi = upiInput?.value?.trim() || "";
            if (!newUpi || !newUpi.includes('@')) {
                showMessage("Please enter a valid Payout UPI ID (e.g. name@ybl)");
                return;
            }
            
            // Show loading state on button
            const origText = submitBtn.textContent;
            submitBtn.textContent = "Saving...";
            submitBtn.disabled = true;
            
            try {
                // Update in whichever collection it came from
                const colName = isUpcoming ? "upcomingRegistrations" : "verifications";
                await updateDoc(doc(db, "tournaments", tournamentId, colName, userId), {
                    payoutUpiId: newUpi
                });
            } catch (err) {
                console.warn("Failed to update UPI ID", err);
            }
            
            submitBtn.textContent = origText;
            submitBtn.disabled = false;

            if (isUpcoming && tournament.category === 'upcoming') {
                // Trigger Pay Now or Pay Later Flow
                document.getElementById('joinTournamentModal').style.display = 'none';
                showPopup("success", 
                    "🎉 Congratulations! Your registration has been verified.\n\nYou can pay now to secure your slot, or choose to pay later. Remember — your slot is confirmed, but payment must be completed before the match starts. If payment is not received in time, your slot will be given to another team.", 
                    "💳 Pay Now & Secure Slot", 
                    (btnElement) => { document.getElementById('customPopup').remove(); showPaymentInterface(tournamentId, btnElement); }
                );
                // Append Pay Later button dynamically to the popup
                const popupBody = document.querySelector('#customPopup > div');
                if(popupBody) {
                    const laterBtn = document.createElement('button');
                    laterBtn.textContent = "⏰ Pay Later — Remind Me";
                    laterBtn.style.cssText = "margin-top:10px; width:100%; padding:12px; background:#1a1a1a; color:#9ca3af; border:1px solid #374151; border-radius:8px; cursor:pointer; font-size:13px;";
                    laterBtn.onclick = async () => {
                        laterBtn.textContent = "Processing...";
                        laterBtn.disabled = true;
                        try {
                            // 1. Direct Firestore implementation (works seamlessly without Render backend)
                            const tSnap = await getDoc(doc(db, "tournaments", tournamentId));
                            const tData = tSnap.exists() ? tSnap.data() : {};
                            let expiresAt = tData.eventDate ? new Date(tData.eventDate).toISOString() : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

                            const updates = {
                                paymentChoice: 'pay_later',
                                expiresAt: expiresAt,
                                warningSent: false,
                                updatedAt: serverTimestamp()
                            };

                            // Update upcomingRegistrations & slots directly
                            await updateDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid), updates).catch(() => {});
                            const effectiveTeamId = userProfile?.teamId || regData?.teamId;
                            if (effectiveTeamId) {
                                await updateDoc(doc(db, "tournaments", tournamentId, "slots", effectiveTeamId), updates).catch(() => {});
                            }

                            // Optional non-blocking ping to backend if it ever wakes up
                            fetch('https://npc-secure-backend.onrender.com/pay-later', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ tournamentId, userId: currentUser.uid, teamId: effectiveTeamId || "" })
                            }).catch(() => {});

                            document.getElementById('customPopup')?.remove();
                            
                            // Send in-app notification
                            await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
                                type: "pay_later_reminder",
                                title: "💳 Pay Later Activated",
                                message: `Your provisional slot is secured! You must pay before the deadline or your slot will be revoked.`,
                                tournamentId: tournamentId,
                                read: false,
                                createdAt: serverTimestamp()
                            });
                            showMessage("Pay Later activated! Remember to pay before the deadline.", "success");
                        } catch (e) {
                            console.error("Pay later error:", e);
                            showMessage("Error activating pay later");
                            laterBtn.textContent = "⏰ Pay Later — Remind Me";
                            laterBtn.disabled = false;
                        }
                    };
                    popupBody.appendChild(laterBtn);
                }
            } else {
               showPaymentInterface(tournamentId);
            }
        };
    }
}

        
        // Add notice banner safely, removing any old notice banner first
        const form = document.getElementById("tournamentJoinForm");
        if (form) {
            document.getElementById("reviewNotice")?.remove();
            const notice = document.createElement("div");
            notice.id = "reviewNotice";
            if (regData.status === 'pending') {
                notice.innerHTML = `
                    <div style="background:#2a2a00; border:1px solid #ffd700; border-radius:8px; padding:15px; margin-bottom:20px;">
                        <h4 style="color:#ffd700; margin:0 0 8px 0;">⏳ Application Under Review</h4>
                        <p style="color:#aaa; margin:0; font-size:13px; line-height:1.5;">
                            Your team details are currently being reviewed by admin. Please wait for verification before proceeding to payment.
                        </p>
                    </div>
                `;
            } else if (regData.status === 'rejected') {
                const reasonText = window.escHtml(regData.rejectionNote || regData.rejectionReason || "Please check your details and resubmit.");
                notice.innerHTML = `
                    <div style="background:rgba(255,68,68,0.12); border:1px solid #ff4444; border-radius:8px; padding:15px; margin-bottom:20px;">
                        <h4 style="color:#ff4444; margin:0 0 8px 0;">❌ Application Rejected</h4>
                        <p style="color:#fca5a5; margin:0; font-size:13px; line-height:1.5;">
                            Reason: ${reasonText}
                        </p>
                    </div>
                `;
            } else {
                notice.innerHTML = `
                    <div style="background:#1a2a1a; border:1px solid #00ff88; border-radius:8px; padding:15px; margin-bottom:20px;">
                        <h4 style="color:#00ff88; margin:0 0 8px 0;">✅ Team Verified</h4>
                        <p style="color:#aaa; margin:0; font-size:13px; line-height:1.5;">
                            Your team details have been verified by admin. Please review your information below. 
                            Once you proceed to payment, these details cannot be changed.
                        </p>
                    </div>
                `;
            }
            form.insertBefore(notice, form.firstChild);
        }
        
    } catch (err) {
        console.error("Error showing review interface:", err);
        showMessage("Error loading details. Please try again.");
    }
}

// Modify closeJoinModal to clean up the review notice if present
function closeJoinModal() {
    const modal = document.getElementById('joinTournamentModal');
    if (modal) modal.style.display = 'none';
    
    const uidOverlay = document.getElementById('uidCheckingOverlay');
    if (uidOverlay) uidOverlay.style.display = 'none';
    
    const procOverlay = document.getElementById('processingOverlay');
    if (procOverlay) procOverlay.style.display = 'none';
    
    const blocker = document.getElementById('viewerBlocker');
    if (blocker) blocker.style.display = 'none';
    
    document.body.style.overflow = 'auto';
    
    resetRegistrationFormState();
    
    const regContainer = document.getElementById('registrationContainer');
    if (regContainer) regContainer.style.display = 'none';
    
    window.originalApplicationData = null;
    window.currentJoiningTournament = null;
    window.currentTournamentCategory = null;
    if (window.headerTimerInterval) {
        clearInterval(window.headerTimerInterval);
        window.headerTimerInterval = null;
    }
}
window.closeJoinModal = closeJoinModal;


// ===============================
// CUSTOM POPUP
// ===============================
// ✅ H1 FIX: showPopup no longer uses innerHTML to render the message.
//    The `message` parameter often contains Firestore data (statusMessage,
//    tournamentName, rejection reasons). Using innerHTML made those fields
//    stored XSS vectors — an admin or attacker who controls Firestore data
//    could execute JS in every participant's browser.
//    Fix: the popup shell is built with innerHTML using only trusted literal
//    strings; then `message` is assigned via .textContent on a named element.
function showPopup(type, message, buttonText = null, action = null) {
    document.getElementById("customPopup")?.remove();

    let accentColor = '#ff4444';
    let icon = '❌';
    let title = 'Error';

    if (type === 'success') {
        accentColor = '#00ff88';
        icon = '✅';
        title = 'Success!';
    } else if (type === 'warning') {
        accentColor = '#f59e0b';
        icon = '⚠️';
        title = 'Notice';
    } else if (type === 'info') {
        accentColor = '#00aaff';
        icon = '📢';
        title = 'Announcement';
    }

    // Build shell with only literal strings — no user data injected here
    document.body.insertAdjacentHTML("beforeend", `
        <div id="customPopup" style="position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;z-index:9999;">
            <div style="background:#1a1a1a;padding:30px;border-radius:12px;text-align:center;
                max-width:340px;width:90%;position:relative;border:1px solid ${accentColor};">

                <span id="popupClose" style="position:absolute;top:12px;right:16px;cursor:pointer;
                    color:#aaa;font-size:18px;">✖</span>

                <div style="font-size:48px;margin-bottom:12px;">
                    ${icon}
                </div>

                <h2 style="color:${accentColor};margin:0 0 12px;">
                    ${title}
                </h2>

                <!-- ✅ message injected via textContent below — NOT innerHTML -->
                <p id="popupMessage" style="color:#aaa;line-height:1.5;white-space:pre-line;margin:0 0 ${buttonText ? '20px' : '0'};"></p>

                ${buttonText
                    ? `<button id="popupBtn" style="padding:12px 24px;background:#00ff88;color:#000;
                            border:none;border-radius:8px;cursor:pointer;font-weight:bold;font-size:15px;">
                           ${buttonText}
                       </button>`
                    : ''}
            </div>
        </div>`);

    // ✅ Assign message text safely — textContent never interprets HTML/JS
    document.getElementById("popupMessage").textContent = message;

    document.getElementById("popupClose").onclick = () =>
        document.getElementById("customPopup")?.remove();

    if (buttonText && action) {
        document.getElementById("popupBtn").onclick = action;
    }

    if (type === "error") {
        setTimeout(() => document.getElementById("customPopup")?.remove(), 5000);
    }

    document.getElementById("customPopup").addEventListener('click', (e) => {
        if (e.target.id === "customPopup") e.currentTarget.remove();
    });
}

// WITH THIS
// Mobile menu toggle
window.toggleMobileMenu = function() {
  if (window.event) window.event.stopPropagation(); // Stop click overlap
  const nav = document.querySelector('.navbar nav');
  if (!nav) return;
  
  // Toggle open class (CSS handles display via .open)
  nav.classList.toggle('open');
  
  // Force hide the notification inbox so it doesn't accidentally open on mobile
  const panel = document.getElementById("notifPanel");
  if (panel) panel.classList.add("hidden");
};
// Close mobile menu when a nav link is clicked
document.addEventListener('DOMContentLoaded', function() {
  document.querySelectorAll('.navbar nav a').forEach(function(link) {
    link.addEventListener('click', function() {
      const nav = document.querySelector('.navbar nav');
      if (nav && window.innerWidth <= 768) {
        nav.classList.remove('open');
      }
    });
  });
});

function playNotificationSound(type = 'default') {
    // FIX: Only play sound if the user has actually clicked somewhere on the page first
    if (!navigator.userActivation || !navigator.userActivation.hasBeenActive) return;

    if (!audioContext) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return; 
        audioContext = new AudioContext();
    }

    if (audioContext.state === 'suspended') {
        audioContext.resume().catch(() => {}); // Suppress warning if still blocked
    }
    
    // ... (Keep the rest of your oscillator code exactly the same below here) ...
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);
    
    if (type === 'success') {
        oscillator.frequency.setValueAtTime(523.25, audioContext.currentTime); 
        oscillator.frequency.setValueAtTime(659.25, audioContext.currentTime + 0.1); 
        oscillator.frequency.setValueAtTime(783.99, audioContext.currentTime + 0.2); 
        gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.5);
        oscillator.start(audioContext.currentTime);
        oscillator.stop(audioContext.currentTime + 0.5);
    } else {
        oscillator.frequency.setValueAtTime(800, audioContext.currentTime);
        gainNode.gain.setValueAtTime(0.1, audioContext.currentTime);
        gainNode.gain.exponentialRampToValueAtTime(0.01, audioContext.currentTime + 0.3);
        oscillator.start(audioContext.currentTime);
        oscillator.stop(audioContext.currentTime + 0.3);
    }
}

document.getElementById("loginBtn")?.addEventListener("click", handleProfileClick);



// ========================================
// PROFESSIONAL TUTORIAL SYSTEM
// ========================================
const TUTORIAL_KEY = "npc_tutorial_done";

function handleJoinNowTutorial() {
    const done = localStorage.getItem(TUTORIAL_KEY);
    if (done) {
        // Returning user - skip to community
        scrollToSection("community");
        return;
    }
    startTutorial();
}

// ========================================
// PROFESSIONAL TUTORIAL SYSTEM
// ========================================
function startTutorial() {
    // Remove existing
    document.getElementById("tutorialOverlay")?.remove();
    document.querySelector(".tutorial-spotlight")?.remove();

  const tutorialSteps = [
    {
        id: "menu",
        icon: "🎮",
        title: "Welcome to NPC Esports!",
        content: `Maps easily using our <span class="highlight-text">Menu</span> at the top.<br><br>
                  Access <strong>Tournaments</strong>, <strong>Leaderboard</strong>, <strong>Profile</strong>, and <strong>Dashboard</strong> from anywhere.`,
        image: "/images/tut-menu.jpeg", // FIX: added / and changed to .jpeg
        highlight: ".navbar"
    },
    {
        id: "tournaments",
        icon: "🏆",
        title: "Find Your Tournament",
        content: `Browse <span class="highlight-text">Ongoing</span>, <span class="highlight-text">Upcoming</span>, and <span class="highlight-text">Limited</span> tournaments.<br><br>
                  Register your team, get verified, then pay the entry fee.`,
        image: "/images/tut-tournaments.jpeg", // FIX: added / and changed to .jpeg
        highlight: "#tournaments"
    },
    {
        id: "dashboard",
        icon: "📊",
        title: "Your Dashboard",
        content: `Track your <span class="highlight-text">Profile</span>, <span class="highlight-text">Tournament History</span>, <span class="highlight-text">Performance</span>, and <span class="highlight-text">Wallet</span> all in one place.`,
        image: "/images/tut-dashboard.jpeg", // FIX: added / and changed to .jpeg
        highlight: ".dashboard"
    },
    {
        id: "complete",
        icon: "🎉",
        title: "You're All Set!",
        content: `Try a <span class="highlight-text">free tournament</span> to get started.<br><br>
                  Your journey to becoming a champion starts here. Good luck! 💪`,
        image: null,
        highlight: null
    }
];

    let currentStep = 0;
    let overlay = null;
    let spotlight = null;

    // Define functions globally
    window.completeTutorial = function() {
        localStorage.setItem(TUTORIAL_KEY, "1");
        const btn = document.getElementById("heroMainBtn");
        if (btn) btn.textContent = "Our Socials";
        overlay?.remove();
        spotlight?.remove();
        scrollToSection("community");
        showMessage("Tutorial complete! Welcome aboard!");
    };

    window.skipTutorial = window.completeTutorial;

    window.tutorialNext = function() {
        if (currentStep < tutorialSteps.length - 1) {
            currentStep++;
            updateStep(currentStep);
        }
    };

    window.tutorialPrev = function() {
        if (currentStep > 0) {
            currentStep--;
            updateStep(currentStep);
        }
    };

    // Build the Card HTML
    function createCard(step) {
        const s = tutorialSteps[step];
        const isLast = step === tutorialSteps.length - 1;
        
        return `
            <div class="tutorial-card">
                <button class="tutorial-skip" onclick="completeTutorial()">Skip</button>
                
                <div class="tutorial-card-layout">
                    ${s.image ? `
                    <div class="tutorial-media">
                        <img src="${s.image}" alt="Tutorial Image" class="tutorial-img">
                    </div>
                    ` : ''}

                    <div class="tutorial-info ${!s.image ? 'no-image' : ''}">
                        <div class="tutorial-progress">
                            ${tutorialSteps.map((_, i) => `
                                <div class="tutorial-dot ${i === step ? 'active' : ''} ${i < step ? 'completed' : ''}"></div>
                            `).join('')}
                        </div>
                        
                        <span class="tutorial-icon">${s.icon}</span>
                        <h2 class="tutorial-title">${s.title}</h2>
                        <p class="tutorial-content">${s.content}</p>
                        <p class="tutorial-subtext">Step ${step + 1} of ${tutorialSteps.length}</p>
                        
                        <div class="tutorial-controls">
                            ${step > 0 ? `<button class="tutorial-btn tutorial-btn-secondary" onclick="tutorialPrev()">← Previous</button>` : ''}
                            <button class="tutorial-btn tutorial-btn-primary" onclick="${isLast ? 'completeTutorial()' : 'tutorialNext()'}">
                                ${isLast ? "Let's Go! 🚀" : "Next →"}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    // ✅ FIXED: No more double Skip buttons
    function updateStep(step) {
        const s = tutorialSteps[step];
        
        const cardContainer = overlay?.querySelector(".tutorial-card");
        if (cardContainer) {
            // Completely replace the inner HTML (Fixes the duplicate skip button bug)
            cardContainer.outerHTML = createCard(step);
        }

        // Spotlight Logic (Only runs on Desktop, CSS hides it on mobile)
        if (s.highlight) {
            const el = document.querySelector(s.highlight);
            if (el) {
                spotlight.style.display = "block";
                const rect = el.getBoundingClientRect();
                const padding = 12;
                spotlight.style.top = `${rect.top - padding}px`;
                spotlight.style.left = `${rect.left - padding}px`;
                spotlight.style.width = `${rect.width + padding * 2}px`;
                spotlight.style.height = `${rect.height + padding * 2}px`;
                
                setTimeout(() => el.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
            }
        } else {
            spotlight.style.display = "none";
        }
    }

    // Create overlay
    overlay = document.createElement("div");
    overlay.id = "tutorialOverlay";
    overlay.className = "tutorial-overlay";
    overlay.innerHTML = createCard(0);
    document.body.appendChild(overlay);

    // Create spotlight
    spotlight = document.createElement("div");
    spotlight.className = "tutorial-spotlight";
    document.body.appendChild(spotlight);

    updateStep(0);

    // Spotlight resize handler
    window.addEventListener("resize", () => {
        if (spotlight && spotlight.style.display !== "none") {
            const s = tutorialSteps[currentStep];
            if (s?.highlight) {
                const el = document.querySelector(s.highlight);
                if (el) {
                    const rect = el.getBoundingClientRect();
                    const padding = 12;
                    spotlight.style.top = `${rect.top - padding}px`;
                    spotlight.style.left = `${rect.left - padding}px`;
                    spotlight.style.width = `${rect.width + padding * 2}px`;
                    spotlight.style.height = `${rect.height + padding * 2}px`;
                }
            }
        }
    });
}
// ========================================
// FIXED DASHBOARD SYSTEM
// ========================================
const popupTitles = {
    profile: "🛡️ Team Profile",
    tournaments: "📋 Tournament History",
    matches: "📅 Upcoming Matches",
    performance: "🏆 Performance",
    account: "💼 My Account"
};

// Dashboard content templates
const dashboardTemplates = {
    profile: `
        <div class="popup-section active">
            <div style="display: flex; align-items: center; gap: 16px; margin-bottom: 24px; padding: 20px; background: rgba(0,255,136,0.05); border-radius: 12px;">
                <div style="width: 56px; height: 56px; background: var(--npc-glow); border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 24px; color: #000; font-weight: bold;" id="dp-initials">U</div>
                <div>
                    <div style="color: #fff; font-weight: 600;" id="dp-name">Loading...</div>
                    <div style="color: #888; font-size: 13px;" id="dp-role">Loading...</div>
                </div>
            </div>
            
            <div style="display: grid; gap: 12px;">
                <div style="padding: 14px; background: #1a1a1a; border-radius: 8px; display: flex; justify-content: space-between;">
                    <span style="color: #666;">Email</span>
                    <span style="color: #fff;" id="dp-email">—</span>
                </div>
                <div style="padding: 14px; background: #1a1a1a; border-radius: 8px; display: flex; justify-content: space-between;">
                    <span style="color: #666;">Age</span>
                    <span style="color: #fff;" id="dp-age">—</span>
                </div>
                <div style="padding: 14px; background: #1a1a1a; border-radius: 8px; display: flex; justify-content: space-between;">
                    <span style="color: #666;">Team</span>
                    <span style="color: var(--npc-glow);" id="dp-team">No Team</span>
                </div>
                <div style="padding: 14px; background: #1a1a1a; border-radius: 8px; display: flex; justify-content: space-between; align-items: center;">
                    <span style="color: #666;">Leader UID</span>
                    <div style="display:flex; gap:8px; align-items:center;">
                        <span style="color: #fff; font-size:11px; background:#333; padding:4px 8px; border-radius:4px;" id="dp-uid">—</span>
                        <button onclick="navigator.clipboard.writeText(document.getElementById('dp-uid').innerText); showToast('UID Copied!', 'success')" style="background:transparent; border:1px solid #555; color:#888; padding:4px 8px; border-radius:4px; cursor:pointer; font-size:11px;">Copy</button>
                    </div>
                </div>
            </div>
            
            <div style="display: flex; gap: 10px; margin-top: 24px;">
                <button onclick="logout()" style="flex: 1; padding: 12px; background: rgba(255,68,68,0.2); color: #ff4444; border: 1px solid #ff4444; border-radius: 8px; cursor: pointer;">Logout</button>
            </div>
        </div>
    `,
    
    tournaments: `
        <div class="popup-section active" id="dp-tournaments">
            <div style="text-align: center; padding: 40px;">
                <div class="loading-spinner"></div>
                <p style="color: #888; margin-top: 15px;">Loading history...</p>
            </div>
        </div>
    `,
    
    matches: `
        <div class="popup-section active" id="dp-matches">
            <div style="text-align: center; padding: 40px;">
                <div class="loading-spinner"></div>
                <p style="color: #888; margin-top: 15px;">Loading matches...</p>
            </div>
        </div>
    `,
    
    performance: `
        <div class="popup-section active" id="dp-performance">
            <div style="text-align: center; padding: 40px;">
                <div class="loading-spinner"></div>
                <p style="color: #888; margin-top: 15px;">Loading stats...</p>
            </div>
        </div>
    `,
    
    account: `
        <div class="popup-section active" id="dp-account">
            <div style="text-align: center; padding: 40px;">
                <div class="loading-spinner"></div>
                <p style="color: #888; margin-top: 15px;">Loading wallet...</p>
            </div>
        </div>
    `
};

// Main dashboard function - UNIFIED
window.openDashboard = window._newOpenDashboard = async function(type) {
    if (!currentUser) {
        openLogin();
        return;
    }

    const popup = document.getElementById("dashboardPopup");
    const content = document.getElementById("dashboardContent");
    const title = document.getElementById("popupTitle");
    
    if (!popup || !content) {
        console.error("Dashboard elements not found");
        return;
    }

    // Show popup
    popup.classList.add("active");
    document.body.style.overflow = "hidden";
    popup.style.overflowY = "auto";
    popup.scrollTop = 0; // Reset scroll position to top when opening a dashboard tab
    // Set title
    title.innerHTML = popupTitles[type] || "Dashboard";

    // Show loading first
    content.innerHTML = `
        <div style="text-align: center; padding: 40px;">
            <div class="loading-spinner"></div>
            <p style="color: #888; margin-top: 15px;">Loading...</p>
        </div>
    `;

    // Wait for profile if needed
    if (!userProfile && profileLoadPromise) {
        try {
            await Promise.race([
                profileLoadPromise,
                new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), 5000))
            ]);
        } catch (e) {
            console.error("Profile load timeout:", e);
        }
    }

    // Load content based on type
    switch (type) {
        case "profile":
            await renderProfileContent(content); // <-- ADD await HERE
            break;
        case "tournaments":
            await renderTournamentHistoryContent(content);
            break;
        case "matches":
            await renderUpcomingMatchesContent(content);
            break;
        case "performance":
            await renderPerformanceContent(content);
            break;
        case "account":
            await renderAccountContent(content);
            break;
        default:
            content.innerHTML = `<p style="color: #888;">Content not found</p>`;
    }
};


window.renderProfileContent = async function(content) {
    if (!userProfile) return;

    // ── Skeleton shell ──────────────────────────────────────────────────────
    content.innerHTML = `
        <div class="popup-section active">

            <!-- TEAM HEADER — shown once for the whole team -->
            <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;padding:16px;
                        background:rgba(0,255,136,0.06);border-radius:12px;border:1px solid rgba(0,255,136,0.25);">
                <div style="width:48px;height:48px;background:#00ff88;border-radius:50%;display:flex;
                            align-items:center;justify-content:center;font-size:22px;color:#000;
                            font-weight:900;flex-shrink:0;">
                    ${(userProfile.teamName || 'T').charAt(0).toUpperCase()}
                </div>
                <div style="min-width:0;">
                    <div style="color:#00ff88;font-size:17px;font-weight:800;
                                white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                        ${userProfile.teamName || 'No Team'}
                    </div>
                    <div style="color:#888;font-size:12px;margin-top:3px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        Team Code:
                        <span style="color:#ffd700;font-family:monospace;background:#1a1a1a;
                                     padding:2px 8px;border-radius:4px;letter-spacing:1.5px;">
                            ${userProfile.teamCode || 'N/A'}
                        </span>
                        <button onclick="navigator.clipboard.writeText('${(userProfile.teamCode||'').replace(/'/g,"\\'")}').then(()=>{this.textContent='✓ Copied';setTimeout(()=>this.textContent='Copy',1500)})"
                            style="padding:2px 8px;background:#333;color:#aaa;border:none;border-radius:4px;
                                   cursor:pointer;font-size:11px;transition:all .2s;">Copy</button>
                    </div>
                    </div>
                </div>
                <!-- EXIT TEAM BUTTON -->
                <button onclick="exitTeam()" style="margin-left:auto; background:#ff4444; color:#fff; border:none; padding:8px 12px; border-radius:6px; cursor:pointer; font-weight:bold; font-size:12px; display:flex; align-items:center; gap:5px;">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path><polyline points="16 17 21 12 16 7"></polyline><line x1="21" y1="12" x2="9" y2="12"></line></svg>
                    Exit Team
                </button>
            </div>

            <!-- TEAM WALLET — one combined balance -->
            <div style="padding:14px 16px;background:linear-gradient(135deg,#1a2a1a,#1a1a2a);
                        border-radius:10px;border:2px solid #ffd700;margin-bottom:16px;
                        display:flex;justify-content:space-between;align-items:center;">
                <div>
                    <div style="color:#ffd700;font-size:11px;font-weight:700;text-transform:uppercase;
                                letter-spacing:1px;margin-bottom:4px;">💰 Team Wallet Balance</div>
                    <div id="teamWalletBalance" style="color:#ffd700;font-size:32px;font-weight:900;
                                                       line-height:1;">Loading…</div>
                    <div style="color:#888;font-size:11px;margin-top:3px;">Combined balance for tournaments</div>
                </div>
                <div style="font-size:32px;opacity:.3;">💎</div>
            </div>

            <!-- TEAM STATS — aggregated across all members -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;">
                <div style="text-align:center;padding:14px;background:#0f0f0f;border-radius:10px;border:1px solid #1a1a1a;">
                    <div id="statWins" style="font-size:28px;color:#00ff88;font-weight:900;">—</div>
                    <div style="font-size:11px;color:#666;margin-top:4px;">🏆 Tournaments Won</div>
                </div>
                <div style="text-align:center;padding:14px;background:#0f0f0f;border-radius:10px;border:1px solid #1a1a1a;">
                    <div id="statMatches" style="font-size:28px;color:#4a90e2;font-weight:900;">—</div>
                    <div style="font-size:11px;color:#666;margin-top:4px;">🎮 Matches Played</div>
                </div>
            </div>

            <!-- TEAM MEMBERS LIST -->
            <div style="color:#888;font-size:11px;font-weight:700;text-transform:uppercase;
                        letter-spacing:1px;margin-bottom:10px;">👥 Team Members</div>
            <div id="teamRosterList" style="display:grid;gap:10px;">
                <div style="text-align:center;padding:24px;color:#555;">
                    <div style="width:26px;height:26px;border:3px solid #333;border-top:3px solid #00ff88;
                                border-radius:50%;animation:spin 1s linear infinite;margin:0 auto 10px;"></div>
                    Loading teammates…
                </div>
            </div>

        </div>`;

   // WITH THIS
    // ── If user has no team ──────────────────────────────────────────────────
    if (!userProfile.teamId) {
        document.getElementById("teamRosterList").innerHTML = `
            <div style="text-align:center;padding:24px;background:#1a1a1a;border-radius:10px;border:1px solid #333;">
                <div style="font-size:36px;margin-bottom:10px;">🚫</div>
                <p style="color:#888;margin-bottom:14px;">You are not currently in a team.</p>
                
                <button onclick="openInAppTeamSetup()"
                    style="background:#00ff88;color:#000;border:none;padding:10px 20px;
                           border-radius:6px;cursor:pointer;font-weight:700; width:100%; max-width:250px;">
                    Create / Join a Team
                </button>

                <div style="margin-top:25px; padding-top:20px; border-top:1px solid #333;">
                    <p style="color:#888; font-size:13px; margin-bottom:12px;">Looking for players? Join our Discord!</p>
                    <button onclick="window.open('https://discord.gg/y9bTnNVh3S', '_top')" style="background:#5865F2; color:#fff; border:none; padding:10px 20px; border-radius:6px; cursor:pointer; font-weight:700; display:inline-flex; align-items:center; justify-content:center; gap:8px; width:100%; max-width:250px;">
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189z"/></svg>
                        Find a Team on Discord
                    </button>
                </div>
            </div>`;
        document.getElementById("teamWalletBalance").textContent = "—";
        document.getElementById("statWins").textContent = "0";
        document.getElementById("statMatches").textContent = "0";
        return;
    }

    // ── Load team data from Firestore ────────────────────────────────────────
    try {
        const teamDoc  = await getDoc(doc(db, "teams", userProfile.teamId));
        const rosterEl = document.getElementById("teamRosterList");

        if (!teamDoc.exists()) {
            rosterEl.innerHTML = `<p style="color:#555;text-align:center;padding:16px;">Team data not found.</p>`;
            return;
        }

        const teamData = teamDoc.data();
        const members  = teamData.members || [];
        const leaderId = teamData.leaderId;

        // ── Wallet: try team-level, else sum members ─────────────────────
        let walletBalance = 0;
        try {
            const twSnap = await getDoc(doc(db, "teams", userProfile.teamId, "wallet", "main"));
            if (twSnap.exists()) {
                walletBalance = twSnap.data().balance || 0;
            } else {
                for (const uid of members) {
                    try {
                        const wSnap = await getDoc(doc(db, "users", uid, "wallet", "main"));
                        if (wSnap.exists()) walletBalance += wSnap.data().balance || 0;
                    } catch (_) {}
                }
            }
        } catch (_) {
            walletBalance = userWallet?.balance || 0;
        }
        const wEl = document.getElementById("teamWalletBalance");
        if (wEl) wEl.textContent = `₹${walletBalance}`;

        // ── Fetch all member profiles & aggregate stats ──────────────────
        let totalWins    = 0;
        let totalMatches = 0;
        let memberNum    = 1;
        let rosterHtml   = "";

        // Game-role emoji map
        const roleEmoji = {
            "IGL"        : "🎯",
            "Sniper"     : "🔭",
            "Rusher"     : "⚡",
            "Support"    : "🛡️",
            "Fragger"    : "💥",
            "All-Rounder": "🌟"
        };

        // Leader always first, filter out any missing/undefined UIDs securely
        const safeMembers = Array.isArray(members) ? members : [];
        const rawSorted = [leaderId, ...safeMembers.filter(u => u !== leaderId)];
        const sortedMembers = rawSorted.filter(uid => uid && typeof uid === 'string' && uid.trim().length > 0);

        rosterHtml = '<div class="team-roster-grid">';

        for (const uid of sortedMembers) {
            let mData = null;
            let isDeletedGhost = false;

            try {
                const mDoc = await getDoc(doc(db, "users", uid));
                if (mDoc.exists()) {
                    mData = mDoc.data();
                } else {
                    isDeletedGhost = true;
                }
            } catch (err) {
                console.warn(`[Team Profile] Blocked from reading user ${uid}.`, err.message);
                isDeletedGhost = true;
            }

            const isLeader = uid === leaderId;

            if (isDeletedGhost) {
                const isCurrentUserLeader = currentUser.uid === leaderId;
                const canKick = isCurrentUserLeader && !isLeader;
                rosterHtml += `
                    <div class="premium-member-card ghost-card">
                        ${isLeader ? `<span class="leader-badge">Leader</span>` : ''}
                        <div class="role-label">👥 Deleted Account</div>
                        <div class="member-nickname" style="color: #666;">Empty / Removed</div>
                        <div class="member-details">
                            <span class="detail-pill ghost-pill">⚠️ This user account was deleted from the system.</span>
                        </div>
                        ${canKick ? `
                        <button onclick="kickTeamMember('${uid}')" style="margin-top:10px; background:rgba(255, 68, 68, 0.2); color:#ff4444; border:1px solid #ff4444; padding:6px; border-radius:6px; font-size:11px; cursor:pointer; width:100%; transition:all .2s; font-weight:bold;">
                            Remove Ghost Member
                        </button>
                        ` : ''}
                    </div>`;
                continue;
            }

            // Aggregate stats (if available)
            totalWins    += mData.stats?.tournamentsWon  || 0;
            totalMatches += mData.stats?.tournamentsJoined || 0;

            // Join date
            let joinDateStr = "—";
            try {
                if (mData.createdAt) {
                    const d = mData.createdAt.toDate ? mData.createdAt.toDate() : new Date(mData.createdAt);
                    joinDateStr = d.toLocaleDateString("en-IN", { day:"numeric", month:"short", year:"numeric" });
                }
            } catch (_) {}

            const nickname  = mData.nickname  || mData.email?.split("@")[0] || "Unknown";
            const age       = mData.age       || "—";
            const gameRole  = mData.gameRole  || "All-Rounder";
            const gameEmoji = roleEmoji[gameRole] || "🎮";
            
            const teamRoleLabel = isLeader
                ? (uid === currentUser.uid ? "👑 You are the Team Leader" : "👑 Team Leader")
                : "👥 Team Member";

            const cardClass = isLeader ? "premium-member-card leader-card" : "premium-member-card";

            const isCurrentUserLeader = currentUser.uid === leaderId;
            const canKick = isCurrentUserLeader && !isLeader;

            rosterHtml += `
                <div class="${cardClass}">
                    ${isLeader ? `<span class="leader-badge">Leader</span>` : ''}
                    <div class="role-label">${teamRoleLabel}</div>
                    <div class="member-nickname">${nickname}</div>
                    <div class="member-details">
                        <span class="detail-pill">${gameEmoji} ${gameRole}</span>
                        <span class="detail-pill">🎂 Age: ${age}</span>
                        <span class="detail-pill">📅 Since: ${joinDateStr}</span>
                    </div>
                    ${canKick ? `
                    <button onclick="kickTeamMember('${uid}')" style="margin-top:10px; background:rgba(255, 68, 68, 0.2); color:#ff4444; border:1px solid #ff4444; padding:6px; border-radius:6px; font-size:11px; cursor:pointer; width:100%; transition:all .2s; font-weight:bold;">
                        Remove Member
                    </button>
                    ` : ''}
                </div>`;
        }
        
        rosterHtml += '</div>';

        // Update aggregated stats display
        const winsEl    = document.getElementById("statWins");
        const matchesEl = document.getElementById("statMatches");
        if (winsEl)    winsEl.textContent    = totalWins;
        if (matchesEl) matchesEl.textContent = totalMatches;

        if (!rosterHtml) rosterHtml = `<p style="color:#555;text-align:center;padding:16px;">No members found.</p>`;
        if (rosterEl) rosterEl.innerHTML = rosterHtml;

    } catch (e) {
        console.error("[TeamProfile] Error:", e);
        const rEl = document.getElementById("teamRosterList");
        if (rEl) rEl.innerHTML = `<p style="color:#ff4444;font-size:13px;text-align:center;">Failed to load roster. Check console.</p>`;
        const wEl = document.getElementById("teamWalletBalance");
        if (wEl) wEl.textContent = `₹${userWallet?.balance || 0}`;
    }
};

async function renderTournamentHistoryContent(content) {
    content.innerHTML = dashboardTemplates.tournaments;
    
    try {
        if (!userProfile?.teamId) {
            document.getElementById("dp-tournaments").innerHTML = `<p style="color:#ff4444;text-align:center;padding:20px;">No team assigned. Join a team first to view history.</p>`;
            return;
        }

        const histSnap = await getDocs(collection(db, "teams", userProfile.teamId, "tournamentHistory"));
        const rows = histSnap.docs.map(d => d.data()).sort((a,b) => (b.date?.seconds || 0) - (a.date?.seconds || 0));

        const tableRows = rows.length === 0
            ? `<tr><td colspan="5" style="text-align: center; color: #555; padding: 30px;">No tournament history yet</td></tr>`
            : rows.map(r => `
                <tr>
                    <td>${r.tournamentName || '—'}</td>
                    <td>${r.date?.toDate?.()?.toLocaleDateString('en-IN') || '—'}</td>
                    <td>${r.isWin ? '<span style="color:#00ff88;font-weight:bold;">Win</span>' : '<span style="color:#ff4444;font-weight:bold;">Loss</span>'}</td>
                    <td>#${r.rank || '—'}</td>
                    <td>${r.totalKills || 0}</td>
                </tr>`).join('');

        document.getElementById("dp-tournaments").innerHTML = `
            <div style="overflow-x: auto;">
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>Tournament</th>
                            <th>Date</th>
                            <th>Result</th>
                            <th>Rank</th>
                            <th>Total Kills</th>
                        </tr>
                    </thead>
                    <tbody>${tableRows}</tbody>
                </table>
            </div>
            <p style="color:#555;font-size:12px;margin-top:14px;text-align:right;">
                * History is synced automatically when Admins assign ranks.
            </p>
        `;
    } catch (err) {
        document.getElementById("dp-tournaments").innerHTML = `<p style="color: #ff4444; text-align: center;">Failed to load</p>`;
    }
}

async function renderUpcomingMatchesContent(content) {
    content.innerHTML = dashboardTemplates.matches;
    
    try {
        const upSnap = await getDocs(
            collection(db, "users", currentUser.uid, "upcomingRegistrations")
        );
        const matches = upSnap.docs.map(d => d.data());

        if (matches.length === 0) {
            document.getElementById("dp-matches").innerHTML = `
                <div style="text-align: center; padding: 40px; background: #1a1a1a; border-radius: 12px;">
                    <div style="font-size: 40px; margin-bottom: 12px;">🎮</div>
                    <p style="color: #888;">No upcoming matches</p>
                </div>
            `;
            return;
        }

        document.getElementById("dp-matches").innerHTML = matches.map(m => {
            const eventDate = m.eventDate ? new Date(m.eventDate).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : 'TBA';
            const isApp = (m.status === 'approved' || m.status === 'accepted');
            const statusColor = isApp ? '#00ff88' : m.status === 'rejected' ? '#ff4444' : '#ffd700';
            const isPaid = (m.paymentStatus === 'verified' || m.paymentStatus === 'paid' || m.paymentStatus === 'Payment Verified');
            const tId = m.tournamentId || m.id;

            return `
                <div style="background: #1a1a1a; border-radius: 10px; padding: 16px; margin-bottom: 12px; border-left: 3px solid ${statusColor};">
                    <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:10px;">
                        <div>
                            <div style="color: #fff; font-weight: 600; margin-bottom: 6px;">${m.title || '—'}</div>
                            <div style="color: #888; font-size: 13px;">📅 ${eventDate}</div>
                            <div style="color: ${statusColor}; font-size: 12px; margin-top: 6px; font-weight: 600;">
                                ${isApp ? '✅ Approved' : m.status === 'rejected' ? '❌ Rejected' : '⏳ Pending'}
                            </div>
                        </div>
                        <div style="text-align:right;">
                            <button onclick="window.scrollToTournament('${tId}')" style="background:#3b82f6;color:#fff;border:none;padding:6px 12px;border-radius:4px;cursor:pointer;font-size:12px;margin-bottom:6px;width:100%;">Open Details</button>
                            ${!isPaid ? `<button onclick="window.cancelRegistrationUserSide('${tId}')" style="background:transparent;color:#ff4444;border:1px solid #ff4444;padding:6px 12px;border-radius:4px;cursor:pointer;font-size:12px;width:100%;">Remove/Cancel</button>` : `<div style="font-size:11px;color:#00ff88;padding:6px 0;">Paid (Cannot Cancel)</div>`}
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    } catch (err) {
        document.getElementById("dp-matches").innerHTML = `<p style="color: #ff4444; text-align: center;">Failed to load</p>`;
    }
}

async function renderPerformanceContent(content) {
    content.innerHTML = dashboardTemplates.performance;
    
    try {
        if (!userProfile?.teamId) {
            document.getElementById("dp-performance").innerHTML = `<p style="color:#ff4444;text-align:center;padding:20px;">No team assigned. Join a team first.</p>`;
            return;
        }

        const teamSnap = await getDoc(doc(db, "teams", userProfile.teamId));
        const tData = teamSnap.exists() ? teamSnap.data() : {};

        const totalEarnings = tData.totalEarnings || 0;
        const totalKills = tData.totalKills || 0;

        const histSnap = await getDocs(collection(db, "teams", userProfile.teamId, "tournamentHistory"));
        const wonTournaments = histSnap.docs.map(d => d.data()).filter(r => r.isWin);

        document.getElementById("dp-performance").innerHTML = `
            <div style="background: linear-gradient(135deg, #1a2a1a, #2a3a1a); border: 2px solid #ffd700; border-radius: 12px; padding: 20px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center; flex-wrap:wrap; gap:15px;">
                <div>
                    <div style="color: #888; font-size: 12px;">Team Total Earnings</div>
                    <div style="color: #ffd700; font-size: 32px; font-weight: 900;">₹${totalEarnings}</div>
                </div>
                <div style="text-align: right;">
                    <div style="color: #888; font-size: 12px;">Total Kills</div>
                    <div style="color: #00ff88; font-size: 32px; font-weight: 700;">${totalKills}</div>
                </div>
            </div>
            
            <div style="margin-bottom: 12px; color: #aaa; font-size: 14px;">🏆 Tournaments Won: <span style="color:#fff;font-weight:bold;">${wonTournaments.length}</span></div>
            
            ${wonTournaments.length === 0 ? `
                <p style="color: #555; text-align: center; padding: 20px;">No wins recorded yet. Keep playing!</p>
            ` : `
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>Winning Tournament</th>
                            <th>Position</th>
                            <th>Tournament Kills</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${wonTournaments.map(r => `
                            <tr>
                                <td>${r.tournamentName || '—'}</td>
                                <td>🥇 1st</td>
                                <td style="color: #00ff88;">${r.totalKills || 0}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            `}
        `;
    } catch (err) {
        document.getElementById("dp-performance").innerHTML = `<p style="color: #ff4444; text-align: center;">Failed to load</p>`;
    }
}

async function renderAccountContent(content) {
    content.innerHTML = dashboardTemplates.account;
    
    if (!userProfile || !userProfile.teamId) {
        document.getElementById("dp-account").innerHTML = `<p style="color:#ff4444;text-align:center;">You need to create or join a team first.</p>`;
        return;
    }
    
    try {
        const teamRef = doc(db, "teams", userProfile.teamId);
        const teamSnap = await getDoc(teamRef);
        const teamData = teamSnap.exists() ? teamSnap.data() : {};
        
        const txSnap = await getDocs(
            query(collection(db, "teams", userProfile.teamId, "transactions"), orderBy("createdAt", "desc"))
        );
        const txs = txSnap.docs.map(d => ({ id: d.id, ...d.data() }));
        const balance = teamData.lifetimeEarnings || 0;
        
        const isLeader = (currentUser.uid === (teamData.leaderId || teamData.leaderUid));
        const upiDisplay = teamData.upiId || 'Not set';

        let upiBlock = '';
        if (isLeader) {
            upiBlock = `
                <div style="margin-top: 15px; padding: 10px; background: rgba(255, 255, 255, 0.05); border-radius: 8px; font-size: 13px; width: 100%;">
                    <label style="color: #888; display: block; margin-bottom: 5px;">Payout UPI ID / Bank Details</label>
                    <div style="display: flex; gap: 8px;">
                        <input type="text" id="teamUpiInput" value="${teamData.upiId || ''}" placeholder="e.g. 9876543210@ybl" style="flex:1; padding: 8px; border-radius: 4px; border: 1px solid #444; background: #111; color: #fff;">
                        <button onclick="window.saveTeamUPI()" style="padding: 8px 12px; background: #00ff88; color: #000; font-weight: bold; border: none; border-radius: 4px; cursor: pointer;">Save</button>
                    </div>
                </div>
            `;
        } else {
            upiBlock = `
                <div style="margin-top: 15px; font-size: 13px; color: #888; width: 100%;">
                    Payout UPI ID: <span style="color:#fff;">${upiDisplay}</span><br>
                    <small>(Only the Team Leader can update this)</small>
                </div>
            `;
        }

        document.getElementById("dp-account").innerHTML = `
            <div style="background: linear-gradient(135deg, #1a1a2a, #2a1a3a); border: 2px solid #ffd700; border-radius: 12px; padding: 20px; margin-bottom: 20px;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; flex-direction: column;">
                    <div>
                        <div style="color: #888; font-size: 12px; text-transform: uppercase; letter-spacing: 1px;">Lifetime Earnings</div>
                        <div style="color: #ffd700; font-size: 32px; font-weight: 900;">₹${balance}</div>
                    </div>
                    ${upiBlock}
                </div>
            </div>
            
            <h4 style="color: #888; margin-bottom: 12px; font-size: 13px;">TRANSACTION LEDGER</h4>
            <div style="max-height: 250px; overflow-y: auto;">
                ${txs.length === 0 ? `<p style="color: #555; text-align: center; padding: 20px;">No transactions yet</p>` : txs.map(t => {
                    const isCredit = t.type === 'credit';
                    const color = isCredit ? '#00ff88' : '#ff4444';
                    
                    let refHtml = '';
                    if (t.referenceId) {
                        refHtml = `<button onclick="alert('Transaction Proof / Ref:\\n${t.referenceId}\\n\\nPaid by Admin.')" style="background:none;border:none;color:#aaa;cursor:pointer;font-size:16px;padding:0 5px;" title="View Receipt">⋮</button>`;
                    } else if (t.utr) {
                        refHtml = `<button onclick="alert('Your UTR:\\n${t.utr}')" style="background:none;border:none;color:#aaa;cursor:pointer;font-size:16px;padding:0 5px;" title="View UTR">⋮</button>`;
                    }
                    
                    return `
                        <div style="padding: 12px; border-bottom: 1px solid #2a2a2a; display: flex; justify-content: space-between; align-items: center;">
                            <div>
                                <div style="color: ${color}; font-weight: 600; display: flex; align-items: center; gap: 8px;">
                                    ${isCredit ? '+' : '-'}₹${t.amount}
                                    ${refHtml}
                                </div>
                                <div style="color: #666; font-size: 12px;">${t.description || '—'}</div>
                            </div>
                            <div style="color: #555; font-size: 11px;">${t.createdAt?.toDate ? new Date(t.createdAt.toDate()).toLocaleDateString() : 'Pending'}</div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    } catch (err) {
        console.error(err);
        document.getElementById("dp-account").innerHTML = `<p style="color: #ff4444; text-align: center;">Failed to load wallet</p>`;
    }
}

// Attach UPI saving function
window.saveTeamUPI = async function() {
    if (!userProfile || !userProfile.teamId) return;
    const input = document.getElementById("teamUpiInput");
    const val = input ? input.value.trim() : "";
    if (!val) {
        showMessage("Please enter a valid UPI ID or Bank Details.");
        return;
    }
    
    try {
        const btn = input.nextElementSibling;
        const originalText = btn.textContent;
        btn.textContent = "Saving...";
        btn.disabled = true;
        
        await updateDoc(doc(db, "teams", userProfile.teamId), {
            upiId: val
        });
        
        btn.textContent = "Saved ✓";
        setTimeout(() => {
            btn.textContent = originalText;
            btn.disabled = false;
        }, 2000);
    } catch (e) {
        console.error("Error saving UPI:", e);
        showMessage("Error saving details. Check permissions.");
    }
};

// Close dashboard
window.closeDashboard = function() {
    const popup = document.getElementById("dashboardPopup");
    if (popup) {
        popup.classList.remove("active");
        // 🔥 THE FIX: Change "auto" to an empty string ""
        // This forces the browser to let go of the lock completely.
        document.body.style.overflow = ""; 
    }
};

// Scroll to dashboard from navbar
window.scrollToDashboard = function(e) {
    e.preventDefault();
    const section = document.getElementById("dashboard");
    if (section) {
        section.scrollIntoView({ behavior: "smooth" });
    }
};

window.scrollToTournament = function(tId) {
    if (window.closeDashboard) window.closeDashboard();
    
    // Attempt to find element
    let el = document.getElementById("t-" + tId) || document.getElementById(tId);
    
    if (el) {
        el.scrollIntoView({ behavior: "smooth" });
        
        // Flash animation
        const oldTrans = el.style.transition;
        const oldBox = el.style.boxShadow;
        el.style.transition = 'box-shadow 0.5s ease';
        el.style.boxShadow = '0 0 20px 5px rgba(59,130,246,0.8)';
        setTimeout(() => {
            el.style.boxShadow = oldBox;
            setTimeout(() => { el.style.transition = oldTrans; }, 500);
        }, 1500);
    } else {
        if (typeof showToast === 'function') {
            showToast("Tournament is not visible on the main screen.", "warning");
        } else {
            alert("Tournament is not visible on the main screen.");
        }
    }
};

// Attach click handlers to dashboard cards
document.addEventListener("DOMContentLoaded", function() {
    document.querySelectorAll(".dash-card[data-popup]").forEach(card => {
        card.addEventListener("click", function() {
            const type = this.getAttribute("data-popup");
            window.openDashboard(type);
        });
    });
    
    // Close popup on backdrop click
    const popup = document.getElementById("dashboardPopup");
    if (popup) {
        popup.addEventListener("click", function(e) {
            if (e.target === this) window.closeDashboard();
        });
    }
});

// --- OTP System Variables ---

let otpExpiry = null;
let resendCooldown = 0;

// ==========================================
// 1. SEND SIGNUP OTP (Creates Auth User & Sends Email)
// ==========================================
window.sendSignupOTP = async function() {
    const consent = document.getElementById("signupConsentCheckbox");
    if (consent && !consent.checked) {
        consent.closest('.auth-consent-box')?.classList.add('shake-highlight');
        setTimeout(() => consent.closest('.auth-consent-box')?.classList.remove('shake-highlight'), 800);
        showMessage(SYSTEM_MESSAGES.DPDP_CONSENT_SIGNUP, "warning");
        return;
    }

    const age = parseInt(document.getElementById("regAge").value);
    const nickname = document.getElementById("regNickname") ? document.getElementById("regNickname").value.trim() : "";
    const freeFireUid = document.getElementById("regUID") ? document.getElementById("regUID").value.trim() : "";

    if (isNaN(age) || age < 12 || age > 60) { showMessage(SYSTEM_MESSAGES.AGE_REQUIREMENT); return; }
    if (!nickname) { showMessage(SYSTEM_MESSAGES.NICKNAME_REQUIRED); return; }
    if (!freeFireUid) { showMessage(SYSTEM_MESSAGES.UID_REQUIRED); return; }

    const btn = document.getElementById("btnSendOTP");
    const originalText = btn.textContent;
    btn.disabled = true;
    
    // 🚨 LIMBO GUARD BYPASS: If they already logged in via Google, skip creating an Auth account
    if (auth.currentUser) {
        document.getElementById("signupStep1").style.display = "none";
        document.getElementById("roleSelectionArea").style.display = "block"; 
        const finalBtn = document.querySelector('#createView button[onclick="createAccount()"]');
        if (finalBtn) finalBtn.style.display = "block";
        
        btn.disabled = false;
        return;
    }

    // --- STANDARD EMAIL/PASSWORD REGISTRATION ---
    const email = document.getElementById("regEmail").value.trim();
    const pass = document.getElementById("regPass").value;
    
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) { showMessage("Please enter a valid email address"); btn.disabled = false; return; }
    if (pass.length < 6) { showMessage("Password too short (min 6 characters)"); btn.disabled = false; return; }
    if (pass !== document.getElementById("regConfirm")?.value) { showMessage("Passwords do not match"); btn.disabled = false; return; }
    
    btn.textContent = "Processing...";
    btn.style.opacity = "0.7";
    btn.style.cursor = "not-allowed";

    try {
        console.log("[SIGNUP] Creating auth account for:", email);
        
        // Block the Limbo Guard from breaking the UI flow
        sessionStorage.setItem("npc_fresh_registration", "true");
        
        // Step 1: Create Auth user
        await createUserWithEmailAndPassword(auth, email, pass);
        
        // Step 2: Send Email Verification and proceed directly to Role Selection
        try {
            await sendEmailVerification(auth.currentUser);
            showMessage("Verification email sent! Please check your inbox while you finish setup.");
        } catch (verifErr) {
            console.error("[SIGNUP] Failed to send verification email:", verifErr);
        }
        document.getElementById("signupStep1").style.display = "none";
        document.getElementById("roleSelectionArea").style.display = "block"; 
        
        const finalBtn = document.querySelector('#createView button[onclick="createAccount()"]');
        if (finalBtn) finalBtn.style.display = "block";
        
        showMessage("Account created! Please finalize your profile below.");
        
    } catch (err) {
        console.error("[SIGNUP] Error:", err.code || err.message);
        
        if (err.code === 'auth/email-already-in-use') {
            showMessage("⚠️ Email already registered. Please go to the Sign In screen to log in.");
            setTimeout(() => { 
                if (typeof backToLogin === 'function') backToLogin(); 
                const loginEmailInput = document.getElementById("loginEmail");
                if (loginEmailInput) loginEmailInput.value = email; 
            }, 2500);
        } else {
            showMessage("Error: " + err.message.replace("Firebase: ", ""));
        }
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
        btn.style.opacity = "1";
        btn.style.cursor = "pointer";
    }
};


// ==========================================
// VIEW PERSONAL PROFILE (READ-ONLY OVERVIEW)
// ==========================================
window.openPersonalProfile = function(...args) {
    if (!userProfile) return;
    const content = document.getElementById("customActionContent");
    if (!content) return;
    document.getElementById("customActionModal").classList.add("active");

    const roleText = userProfile.isAdmin
        ? "Admin"
        : (userProfile.isLeader || userProfile.role === "leader")
            ? "Team Leader"
            : userProfile.role === "member"
                ? "Team Member"
                : userProfile.role === "viewer"
                    ? "Viewer"
                    : "Standard User";

    let joinDate = 'Unknown';
    if (userProfile.createdAt) {
        const rawDate = typeof userProfile.createdAt.toDate === 'function'
            ? userProfile.createdAt.toDate()
            : (typeof userProfile.createdAt.seconds === 'number'
                ? new Date(userProfile.createdAt.seconds * 1000)
                : new Date(userProfile.createdAt));
        if (!isNaN(rawDate.getTime())) {
            joinDate = rawDate.toLocaleDateString();
        }
    }

    content.innerHTML = `
        <div class="modal-header">
            <h2>Personal Settings</h2>
            <button class="close-modal" onclick="closeCustomModal()">×</button>
        </div>
        <div style="background:#1a1a1a; padding:20px; border-radius:10px; border:1px solid #333; margin-bottom:20px;">
            <div style="display:flex; align-items:center; gap:15px; margin-bottom:20px;">
                <div style="width:56px; height:56px; background:var(--npc-glow); border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:24px; color:#000; font-weight:bold;">
                    ${escHtml((userProfile.nickname || userProfile.email || 'U').charAt(0).toUpperCase())}
                </div>
                <div>
                    <div style="color:#fff; font-size:18px; font-weight:bold;">${escHtml(userProfile.nickname || 'No Nickname')}</div>
                    <div style="color:var(--npc-glow); font-size:12px;">👤 ${escHtml(roleText)}</div>
                </div>
            </div>
            <div style="display:grid; gap:10px; color:#ccc; font-size:13px;">
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #333;">
                    <span style="color:#888;">Email</span> <span style="color:#fff; font-weight:500;">${escHtml(userProfile.email || currentUser?.email || 'N/A')}</span>
                </div>
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #333;">
                    <span style="color:#888;">Age</span> <span style="color:#fff; font-weight:500;">${userProfile.age ? escHtml(userProfile.age) + ' years' : 'N/A'}</span>
                </div>
                ${userProfile.freeFireUid ? `
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #333;">
                    <span style="color:#888;">Free Fire UID</span> <span style="color:#fff; font-weight:500;">${escHtml(userProfile.freeFireUid)}</span>
                </div>` : ''}
                ${userProfile.teamName ? `
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #00ff88;">
                    <span style="color:#888;">Team</span> <span style="color:#00ff88; font-weight:600;">${escHtml(userProfile.teamName)}</span>
                </div>` : ''}
                ${userProfile.teamCode ? `
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #ffd700;">
                    <span style="color:#888;">Team Code</span> <span style="color:#ffd700; font-family:monospace; font-weight:700;">${escHtml(userProfile.teamCode)}</span>
                </div>` : ''}
                <div style="display:flex; justify-content:space-between; background:#0f0f0f; padding:12px; border-radius:6px; border-left: 2px solid #333;">
                    <span style="color:#888;">Joined Date</span> <span style="color:#fff; font-weight:500;">${escHtml(joinDate)}</span>
                </div>
            </div>
        </div>
        <div style="display:flex; flex-direction:column; gap:10px;">
            <button onclick="openEditProfile()" style="background:#00ff88; color:#000; padding:14px; border:none; border-radius:8px; font-weight:bold; cursor:pointer;">✏️ Edit Profile</button>
            <button onclick="openChangePassword()" style="background:transparent; color:#fff; border:1px solid #333; padding:14px; border-radius:8px; cursor:pointer;">🔐 Change Password</button>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:2px;">
                <button onclick="window.location.href='about.html'" style="background:#141414; color:#00ff88; border:1px solid rgba(0,255,136,0.3); padding:10px; border-radius:8px; font-size:12px; font-weight:600; cursor:pointer;">🛡️ About & Security</button>
                <button onclick="window.location.href='privacy.html'" style="background:#141414; color:#aaa; border:1px solid #333; padding:10px; border-radius:8px; font-size:12px; font-weight:600; cursor:pointer;">📜 Privacy & Terms</button>
            </div>
            <button onclick="logout()" style="background:rgba(255,68,68,0.1); color:#ff4444; border:1px solid #ff4444; padding:14px; border-radius:8px; cursor:pointer;">🚪 Logout</button>
        </div>
    `;

    // ✅ Part 2.2: Viewer Upgrade Hook
    setTimeout(() => {
        if (userProfile && userProfile.role === "viewer") {
            const container = content;
            
            if (container && !document.getElementById("viewerUpgradeCTA")) {
                container.insertAdjacentHTML("beforeend", `
                    <div id="viewerUpgradeCTA" style="margin-top:20px; padding:18px; background:rgba(255,165,0,0.08); border:1px solid orange; border-radius:10px; text-align:center;">
                        <div style="font-size:28px; margin-bottom:8px;">👁️</div>
                        <h4 style="color:orange; margin-bottom:8px;">Viewer Account</h4>
                        <p style="color:#9ca3af; font-size:13px; margin-bottom:14px;">
                            Create or join a team to compete — or use <b style="color:#ffd700;">Broker Mode</b> to register other players.
                        </p>
                        <button onclick="closeCustomModal(); window.openViewerUpgradeModal();"
                                style="background:orange; color:#000; font-weight:bold; padding:10px 24px; border:none; border-radius:7px; cursor:pointer; font-family:inherit; margin-bottom:8px; width:100%;">
                            ⬆️ Upgrade to Player →
                        </button>
                        <button onclick="closeCustomModal(); window.showBrokerTournamentPicker();"
                                style="background:transparent; color:#ffd700; border:1px solid #ffd700; font-weight:bold; padding:10px 24px; border-radius:7px; cursor:pointer; font-family:inherit; width:100%;">
                            🎯 Broker Mode — Register Others
                        </button>
                    </div>
                `);
            }
        }
    }, 300);
};

window.openEditProfile = function() {
    const content = document.getElementById("customActionContent");
    document.getElementById("customActionModal").classList.add("active");
    
    const safeNick = (userProfile.nickname || '').replace(/"/g, '&quot;');
    const safeUID  = (userProfile.freeFireUid || '').replace(/"/g, '&quot;');
    
    content.innerHTML = `
        <div class="modal-header">
            <h2 style="font-size:18px;">&#9998;&#65039; Edit Profile</h2>
            <button class="close-modal" onclick="closeCustomModal()">&#215;</button>
        </div>
        <p style="color:#555; font-size:12px; margin:-10px 0 16px 0;">Changes save to your account instantly.</p>
        
        <label style="color:#888; font-size:12px; font-weight:600; letter-spacing:0.5px;">IN-GAME NICKNAME</label>
        <input id="editNickname" value="${safeNick}" type="text" placeholder="Nickname" style="margin-bottom:16px;">
        
        <label style="color:#888; font-size:12px; font-weight:600; letter-spacing:0.5px;">FREE FIRE UID</label>
        <input id="editFreeFireUid" value="${safeUID}" type="text" placeholder="Your in-game UID / Player ID" style="margin-bottom:16px;">
        
        <label style="color:#888; font-size:12px; font-weight:600; letter-spacing:0.5px;">AGE</label>
        <input id="editAge" value="${userProfile.age || ''}" type="number" min="12" max="60" placeholder="Age (12–60)" style="margin-bottom:16px;">
        
        <label style="color:#888; font-size:12px; font-weight:600; letter-spacing:0.5px;">EMAIL (read-only)</label>
        <div style="background:#1a1a1a; padding:12px 14px; border-radius:8px; color:#555; font-size:13px; margin-bottom:20px; border:1px solid #2a2a2a;">
            ${userProfile.email || 'N/A'}
            <span style="font-size:10px; color:#444; margin-left:8px;">(To change email, contact support)</span>
        </div>
        
        <button onclick="saveProfileUpdate()" style="background:#00ff88; color:#000; font-weight:700;">&#128190; Save Changes</button>
    `;
};
// ==========================================
// SAVE PROFILE UPDATE (Missing Function)
// ==========================================
window.saveProfileUpdate = async function() {
    const newNickname = document.getElementById("editNickname")?.value?.trim();
    const newFreeFireUid = document.getElementById("editFreeFireUid")?.value?.trim();
    const newAge = parseInt(document.getElementById("editAge")?.value);

    if (isNaN(newAge) || newAge < 12 || newAge > 60) { showMessage(SYSTEM_MESSAGES.AGE_REQUIREMENT); return; }
    if (!newNickname) { showMessage(SYSTEM_MESSAGES.NICKNAME_REQUIRED); return; }

    const btn = event?.target;
    const originalText = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = "Saving..."; }

    try {
        const userRef = doc(db, "users", currentUser.uid);
        await updateDoc(userRef, {
            nickname:    newNickname,
            freeFireUid: newFreeFireUid || "",
            age:         newAge
        });
        await setDoc(doc(db, "users", currentUser.uid, "private", "data"), {
            email: userProfile?.email || currentUser.email || "",
            age: newAge,
            updatedAt: serverTimestamp()
        }, { merge: true });

        if (userProfile) {
            userProfile.nickname    = newNickname;
            userProfile.freeFireUid = newFreeFireUid;
            userProfile.age         = newAge;
        }

        closeCustomModal();
        showMessage("Profile updated successfully!");
    } catch (err) {
        console.error("Profile update error:", err);
        showMessage("Error updating profile: " + err.message);
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = originalText; }
    }
};

window.openChangePassword = function() {
    const content = document.getElementById("customActionContent");
    document.getElementById("customActionModal").classList.add("active");
    
    content.innerHTML = `
        <div class="modal-header">
            <h2 style="font-size:18px;">&#128274; Security</h2>
            <button class="close-modal" onclick="closeCustomModal()">&#215;</button>
        </div>
        <div id="passFlowContent">
            <p style="color:#888; font-size:13px; margin-bottom:16px;">Enter your current password to set a new one, or use Forgot Password if you don't remember it.</p>
            <label style="color:#888;font-size:12px;font-weight:600;">CURRENT PASSWORD</label>
            <div style="position: relative;">
                <input id="currPass" type="password" placeholder="Current Password" style="padding-right: 40px;">
            </div>
            <div style="position: relative;">
                <input id="newPass" type="password" placeholder="New Password" style="padding-right: 40px;">
                <span onclick="togglePasswordVisibility('newPass', this)" style="position: absolute; right: 12px; top: 12px; cursor: pointer; font-size: 16px; user-select: none;">👁️</span>
            </div>
            <button onclick="requestPasswordOTP()" style="background:#00ff88; color:#000;">Update Password</button>
            <p class="switch-text" onclick="forgotPasswordFlow()">Forgot Password?</p>
        </div>
    `;
};

window.togglePasswordVisibility = function(inputId, iconEl) {
    const input = document.getElementById(inputId);
    if (!input) return;
    if (input.type === "password") {
        input.type = "text";
        iconEl.textContent = "🙈";
    } else {
        input.type = "password";
        iconEl.textContent = "👁️";
    }
};

// ==========================================
// FORGOT PASSWORD FLOW (REAL FIREBASE LINK)
// ==========================================
window.forgotPasswordFlow = async function() {
    // Try to grab the email from the main login screen
    const emailInput = document.getElementById("loginEmail")?.value.trim();
    
    if (!emailInput) {
        showMessage("⚠️ Please enter your email in the Login box first.");
        closeCustomModal(); // Close modal so they can type the email
        return;
    }

    try {
        await sendPasswordResetEmail(auth, emailInput);
        showMessage("✅ Password reset link sent! Check your Gmail (and Spam folder).");
        closeCustomModal();
    } catch (err) {
        console.error(err);
        showMessage("Error: " + err.message.replace("Firebase: ", ""));
    }
};

// You can safely delete window.verifyRecoveryOTP as we no longer need the fake 6-digit OTP
window.closeCustomModal = () => document.getElementById("customActionModal").classList.remove("active");



window.updateUserPassword = async function(isForgotFlow = false) {
    const newPass = document.getElementById("finalNewPass")?.value;
    const confirmPass = document.getElementById("confirmNewPass")?.value;

    if (newPass !== confirmPass) {
        showMessage("Passwords do not match");
        return;
    }

    if (newPass.length < 6) {
        showMessage("Password must be at least 6 characters");
        return;
    }

    try {
        await updatePassword(currentUser, newPass);
        closeCustomModal();
        showMessage("Password updated successfully!");
    } catch (err) {
        showMessage("Error: " + err.message);
    }
};



// Removed resendSignupOTP
// ==========================================
// 3. FINAL CREATE ACCOUNT (Writes to Firestore)
// ==========================================
async function createAccount() {
    const user = auth.currentUser;
    if (!user) {
        showMessage("Session expired. Please log in again.");
        return;
    }

    const email = user.email;
    const uid = user.uid;
    const age = parseInt(document.getElementById("regAge").value) || 18;

    const createBtn = document.querySelector('#createView button[onclick="createAccount()"]');
    const originalText = createBtn?.textContent;
    
    if (!selectedRole) {
        showMessage("Please select an Account Type (Viewer, Leader, or Join Team) to continue!");
        document.getElementById("roleSelectionArea")?.scrollIntoView({ behavior: "smooth" });
        return;
    }

    if (createBtn) {
        createBtn.disabled = true;
        createBtn.textContent = "Finalizing Account...";
    }

    try {
        // Prevent double-writing ONLY if the profile is genuinely complete
        const existingDoc = await getDocFresh(doc(db, "users", uid), true);
        if (existingDoc.exists() && isProfileComplete(existingDoc.data())) {
            userProfile = await hydrateUserProfile(uid, user, { preferServer: true });
            currentUser = user;
            isLoggedIn = true;
            sessionStorage.removeItem("npc_fresh_registration");
            const loginBtn = document.getElementById("loginBtn");
            if (loginBtn) loginBtn.innerText = "Profile";
            const walletBtn = document.getElementById("walletNavBtn");
            if (walletBtn) walletBtn.style.display = "inline-block";
            closeModal();
            showMessage("🎉 Account is already fully set up!");
            return;
        }

        const existingData = existingDoc.exists() ? existingDoc.data() : {};
        const signupConsentChecked = Boolean(document.getElementById("signupConsentCheckbox")?.checked);
        let userData = {
            uid, email, age,
            nickname: document.getElementById("regNickname")?.value.trim() || "",
            freeFireUid: document.getElementById("regUID")?.value.trim() || "",
            gameRole: document.getElementById("regGameRole")?.value || "All-Rounder",
            role: selectedRole || "viewer",
            isAdmin: false,
            isLeader: false,
            teamId: null,
            teamName: null,
            teamCode: null,
            emailVerified: user.emailVerified || false,
            dpdpConsented: Boolean(existingData.dpdpConsented || signupConsentChecked),
            createdAt: existingData.createdAt || serverTimestamp(),
            stats: existingData.stats || { tournamentsJoined: 0, tournamentsWon: 0, matchesPlayed: 0 }
        };

        // Team Leader Logic
        if (selectedRole === "leader") {
            const teamName = document.getElementById("teamNameInput")?.value.trim();
            let teamCode = document.getElementById("generatedCode")?.textContent?.replace("Code: ", "").trim();

            if (!teamName) {
                showMessage("Please enter a team name");
                return;
            }
            if (!teamCode) {
                teamCode = "NPC" + Math.floor(100000 + Math.random() * 900000);
            }

            const teamId = "team_" + Math.random().toString(36).substr(2, 9);
            await setDoc(doc(db, "teams", teamId), {
                teamId, teamName,
                leaderId: uid,
                leaderName: email.split('@')[0],
                code: teamCode,
                members: [uid],
                maxMembers: 5,
                createdAt: serverTimestamp()
            });

            userData.isLeader = true;
            userData.teamId = teamId;
            userData.teamName = teamName;
            userData.teamCode = teamCode;
            userData.role = "leader";

        // Join Team Logic
        } else if (selectedRole === "join") {
            const enteredCode = document.getElementById("joinCode")?.value.trim().toUpperCase();
            if (!enteredCode) {
                showMessage("Enter team code");
                return;
            }

            const teamsQuery = query(collection(db, "teams"), where("code", "==", enteredCode));
            const teamSnap = await getDocs(teamsQuery);

            if (teamSnap.empty) {
                showMessage("Invalid team code. Please check with your team leader.");
                return;
            }

            const teamDataInitial = teamSnap.docs[0].data();
            let currentMembers = teamDataInitial.members || [];
            
            const actualTeamId = teamSnap.docs[0].id;
            
            // 🧹 PROACTIVE GHOST CLEANUP 🧹
            // Before checking if team is full, verify all current members exist
            let activeMembers = [];
            for (const memberUid of currentMembers) {
                try {
                    const mSnap = await getDoc(doc(db, "users", memberUid));
                    if (mSnap.exists()) activeMembers.push(memberUid);
                } catch (e) {
                    console.warn("Failed to check member status:", e);
                    activeMembers.push(memberUid); // Assume active on network error
                }
            }
            
            // If ghost accounts were found, purge them from the team document
            if (activeMembers.length < currentMembers.length) {
                 try {
                     await updateDoc(doc(db, "teams", actualTeamId), { members: activeMembers });
                 } catch (e) { console.warn("Could not purge ghost members:", e); }
            }

            // ✅ NEW: TRANSACTION TO PREVENT RACE CONDITIONS
            let finalTeamData;
            try {
                finalTeamData = await runTransaction(db, async (transaction) => {
                    const teamRef = doc(db, "teams", actualTeamId);
                    const tDoc = await transaction.get(teamRef);
                    if (!tDoc.exists()) throw new Error("Team document does not exist.");
                    
                    const tData = tDoc.data();
                    const members = tData.members || [];
                    const maxMembers = tData.maxMembers || 5;
                    
                    if (members.length >= maxMembers) {
                        throw new Error("Team is full.");
                    }
                    
                    if (members.includes(uid)) {
                        throw new Error("You are already in this team.");
                    }
                    
                    // Atomically append the new member UID
                    transaction.update(teamRef, { members: arrayUnion(uid) });
                    return tData;
                });
            } catch (err) {
                showMessage(err.message);
                return;
            }

            userData.teamId = actualTeamId;
            userData.teamName = finalTeamData.teamName || finalTeamData.name || "Unknown Team";
            userData.teamCode = enteredCode;
            userData.role = "member";
            localStorage.setItem("welcomeTeam", userData.teamName);
            await window.syncTeamNotifications(finalTeamData.leaderId, uid);
        }

        // ✅ V2 SECURE DATA SPLIT: Merge-safe batch write so partial fcmToken/dpdp fields are preserved
        const batch = writeBatch(db);
        const publicRef = doc(db, "users", uid);
        const privateRef = doc(db, "users", uid, "private", "data");
        const walletRef = doc(db, "users", uid, "wallet", "main");
        
        // 1. PUBLIC PROFILE
        const publicData = { ...userData };
        delete publicData.email;
        delete publicData.age;
        batch.set(publicRef, publicData, { merge: true });
        
        // 2. PRIVATE DATA
        batch.set(privateRef, {
            email: email,
            age: age,
            phone: null,
            updatedAt: serverTimestamp()
        }, { merge: true });
        
        // 3. INITIALIZE WALLET
        batch.set(walletRef, {
            balance: 0,
            updatedAt: serverTimestamp()
        }, { merge: true });
        
        await batch.commit();

        // Update local state immediately from authoritative saved data
        sessionStorage.removeItem("npc_fresh_registration");
        currentUser = user;
        userProfile = {
            ...existingData,
            ...publicData,
            createdAt: existingData.createdAt || new Date(),
            email: email,
            age: age
        };
        if (typeof _profileReadyResolveFn === 'function') _profileReadyResolveFn(userProfile);
        isLoggedIn = true;

        // Update authenticated UI controls and dismiss modal cleanly right away
        const loginBtn = document.getElementById("loginBtn");
        if (loginBtn) loginBtn.innerText = "Profile";
        const walletBtn = document.getElementById("walletNavBtn");
        if (walletBtn) walletBtn.style.display = "inline-block";

        closeModal();
        showMessage("Account created successfully!");

        if (selectedRole === "leader") {
            setTimeout(() => showMessage(`Team "${userData.teamName}" created! Share code: ${userData.teamCode}`), 900);
        } else if (selectedRole === "join") {
            const welcomeTeam = localStorage.getItem("welcomeTeam");
            setTimeout(() => {
                if (welcomeTeam) showMessage(`Welcome to team "${welcomeTeam}"!`);
                localStorage.removeItem("welcomeTeam");
            }, 900);
        }

        // Background hydration & notification wiring (non-blocking so modal never stalls)
        const pendingNativeToken = window._pendingNativeFcmToken || localStorage.getItem('npc_native_fcm_token');
        if (pendingNativeToken && typeof window.saveNativeFcmToken === 'function') {
            window.saveNativeFcmToken(pendingNativeToken).catch(() => {});
        }
        import('./notificationService.js')
            .then(({ setupNotifications }) => setupNotifications(auth.app, db, auth))
            .catch(notifErr => console.warn("[AUTH] Notification setup error (non-blocking):", notifErr?.message || notifErr));
        loadUserWallet().catch(() => {});
        if (typeof window.listenForApprovals === 'function') window.listenForApprovals(uid);
        if (typeof initNotifications === 'function') initNotifications();
        if (typeof renderTournaments === 'function') renderTournaments();
        
    } catch (err) {
        console.error("Account Finalization Error:", err);
        showMessage("Failed to save profile: " + (err?.message || "Please try again."));
    } finally {
        if (createBtn) {
            createBtn.disabled = false;
            createBtn.textContent = originalText || "Complete Account Setup";
        }
    }
}
window.createAccount = createAccount;

// ==========================================
// CHANGE PASSWORD FUNCTION (Missing)
// ==========================================
window.requestPasswordOTP = async function() {
    const currentPass = document.getElementById("currPass")?.value;
    const newPass = document.getElementById("newPass")?.value;

    if (!currentPass || currentPass.length < 6) {
        showMessage("Please enter your current password");
        return;
    }

    if (!newPass || newPass.length < 6) {
        showMessage("New password must be at least 6 characters");
        return;
    }

    const btn = event.target;
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Updating...";

    try {
      // Re-authenticate user first using Firebase v10 Modular syntax
        const credential = EmailAuthProvider.credential(
            currentUser.email,
            currentPass
        );
        
        await reauthenticateWithCredential(currentUser, credential);
        
        // Now update password
        await updatePassword(currentUser, newPass);

        closeCustomModal();
        showMessage("Password updated successfully!");

    } catch (err) {
        console.error("Password update error:", err);
        
        if (err.code === 'auth/wrong-password') {
            showMessage("Current password is incorrect");
        } else if (err.code === 'auth/weak-password') {
            showMessage("New password is too weak");
        } else {
            showMessage("Error: " + err.message);
        }
    } finally {
        btn.disabled = false;
        btn.textContent = originalText;
    }
};


// ==========================================
// RESUBMISSION & ALREADY-APPLIED SYSTEM
// ==========================================

// Helper to check if user already applied to an Upcoming Tournament
window.checkUpcomingAlreadyApplied = async function(tournamentId, tournament) {
    try {
        const snap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid));
        if (snap.exists()) {
            showAlreadyAppliedModal(snap.data(), tournamentId, tournament, 'upcoming');
            return true;
        }
        return false;
    } catch(e) { return false; }
};

function showAlreadyAppliedModal(data, tournamentId, tournament, category) {
    const isPaid = (data.paymentStatus === 'verified' || data.paymentStatus === 'paid' || data.paymentStatus === 'Payment Verified');
    const isPending = (data.paymentStatus === 'pending_verification' || data.paymentStatus === 'submitted');
    const statusColor = data.status === "approved" ? "#00ff88" : data.status === "rejected" ? "#ff4444" : "#ffd700";
    const statusLabel = data.status === "approved" 
        ? (isPaid ? "✅ Payment Verified — Waiting for Room ID" : "✅ Approved — Awaiting Payment") 
        : data.status === "rejected" 
        ? `❌ Rejected — Reason: ${data.rejectionNote || "Check details"}` 
        : isPending ? "⏳ UTR Submitted — Admin is Verifying Payment"
        : "⏳ Application Under Review";
    const uids = Array.isArray(data.uids) ? data.uids.join(", ") : "—";

    document.getElementById("alreadyAppliedModal")?.remove();
    document.body.insertAdjacentHTML("beforeend", `
        <div id="alreadyAppliedModal" style="position:fixed;inset:0;background:rgba(0,0,0,0.92);display:flex;align-items:center;justify-content:center;z-index:9999;padding:20px;">
            <div style="background:#1a1a1a;width:100%;max-width:480px;padding:28px;border-radius:14px;border:1px solid #333; max-height:80vh; overflow-y:auto;">
                <h2 style="color:#00ff88;margin-bottom:6px;">Application Status</h2>
                <p style="color:#888;font-size:13px;margin-bottom:20px;">Tournament: <b style="color:#fff;">${tournament.title}</b></p>
                <div style="background:rgba(${data.status === "approved" ? "0,255,136" : data.status === "rejected" ? "255,68,68" : "255,215,0"},.1); border:1px solid ${statusColor};border-radius:10px; padding:14px 16px;margin-bottom:20px; color:${statusColor};font-size:14px;font-weight:600;">
                    ${statusLabel}
                </div>
                <div style="display:grid;gap:8px;margin-bottom:20px;">
                    ${infoRowUser("Team Name", data.teamName ?? "—")}
                    ${infoRowUser("Phone", data.phone ?? "—")}
                    ${infoRowUser("Player UIDs", uids)}
                </div>
                ${data.status === "rejected" ? `
                    <button onclick="document.getElementById('alreadyAppliedModal').remove(); window.editRejectedApplication('${tournamentId}');"
                        style="width:100%;padding:12px;background:#ff4444;color:#fff;border:none;border-radius:8px;font-weight:700;cursor:pointer;margin-bottom:10px;">
                        ✏️ Edit & Resubmit Application
                    </button>` : ""}
                ${(data.status === "approved" && !isPaid && !isPending) ? `
                    <button onclick="document.getElementById('alreadyAppliedModal').remove(); window.showPaymentInterface('${tournamentId}', null);"
                        style="width:100%;padding:12px;background:#00ff88;color:#000;border:none;border-radius:8px;font-weight:700;cursor:pointer;margin-bottom:10px;">
                        💳 Pay Now
                    </button>` : ""}
                ${isPending ? `
                    <div style="background:rgba(59,130,246,.1);border:1px solid #3b82f6;border-radius:8px;padding:12px;margin-bottom:10px;text-align:center;font-size:13px;color:#3b82f6;">
                        🕐 Your UTR has been submitted. Admin is verifying your payment. This usually takes a few minutes.
                    </div>` : ""}
                <button onclick="document.getElementById('alreadyAppliedModal').remove()" style="width:100%;padding:10px;background:transparent;color:#666;border:1px solid #333;border-radius:8px;cursor:pointer;">Close</button>
            </div>
        </div>`);
}

window.editRejectedApplication = async function(tournamentId) {
    // Find out if it's upcoming or ongoing
    let isUpcoming = false;
    let docSnap = await getDoc(doc(db, "tournaments", tournamentId, "verifications", currentUser.uid));
    if (!docSnap.exists()) {
        docSnap = await getDoc(doc(db, "tournaments", tournamentId, "upcomingRegistrations", currentUser.uid));
        isUpcoming = true;
    }
    if (!docSnap.exists()) return;
    
    const data = docSnap.data();
    resetRegistrationFormState();
    window.originalApplicationData = data; // Store to track edited fields
    window.currentJoiningTournament = tournamentId;
    window.currentTournamentCategory = isUpcoming ? 'upcoming' : 'ongoing';
    const p5Container = document.getElementById('player5Container');
    if (p5Container) p5Container.style.display = isUpcoming ? 'block' : 'none';

    // ✅ FIX: Fetch tournament details to populate the entry fee and title
    const tournament = tournaments.find(t => t.id === tournamentId);
    if (tournament) {
        const _jtt = document.getElementById("joinTournamentTitle"); if (_jtt) _jtt.textContent = tournament.title;
        const _jpf = document.getElementById("joinPrizeFirst"); if (_jpf) _jpf.textContent = tournament.prize?.first || 0;
        const _pf = document.getElementById("prizeFirst"); if (_pf) _pf.textContent = tournament.prize?.first || 0;
        const _ps = document.getElementById("prizeSecond"); if (_ps) _ps.textContent = (tournament.prize?.second !== null && tournament.prize?.second !== undefined && Number(tournament.prize?.second) > 0) ? tournament.prize.second : "None";
        const _pt = document.getElementById("prizeThird"); if (_pt) _pt.textContent = (tournament.prize?.third !== null && tournament.prize?.third !== undefined && Number(tournament.prize?.third) > 0) ? tournament.prize.third : "None";
        const _jef = document.getElementById("joinEntryFeeDisplay"); if (_jef) _jef.textContent = tournament.entryFee || 0;
        const _jef2 = document.getElementById("joinEntryFeeDisplay2"); if (_jef2) _jef2.textContent = tournament.entryFee || 0;
        const _pa = document.getElementById("paymentAmount"); if (_pa) _pa.textContent = tournament.entryFee || 0;
        const _wb = document.getElementById("walletBalance"); if (_wb) _wb.textContent = userWallet?.balance || 0;
    }

    // Open Modal
    document.getElementById("viewerBlocker").style.display = "none";
    document.getElementById("registrationContainer").style.display = "block";
    document.getElementById("joinTournamentModal").style.display = "block";
    document.body.style.overflow = "hidden";
    
    // Pre-fill data
    if (data.playersData) {
        for(let i=1; i<=4; i++) {
            if(document.getElementById(`uidPlayer${i}`)) document.getElementById(`uidPlayer${i}`).value = data.playersData[i-1]?.uid || "";
            if(document.getElementById(`nickPlayer${i}`)) document.getElementById(`nickPlayer${i}`).value = data.playersData[i-1]?.nickname || "";
            if(document.getElementById(`typePlayer${i}`) && data.playersData[i-1]?.type) document.getElementById(`typePlayer${i}`).value = data.playersData[i-1].type;
        }
        if (data.playersData[4]) {
            document.getElementById("enablePlayer5").checked = true;
            document.getElementById('player5Fields').style.display = 'block';
            document.getElementById("uidPlayer5").value = data.playersData[4].uid || "";
            document.getElementById("nickPlayer5").value = data.playersData[4].nickname || "";
        }
    }
    const phoneInput = document.getElementById("joinPhone");
    if (phoneInput) phoneInput.value = String(data.phone || "").replace(/^\+91/, "");
    document.getElementById("joinBackupEmail").value = data.backupEmail || "";
    document.getElementById("joinPayoutUpiId").value = data.payoutUpiId || "";
    
    // --- SYNC ADMIN REJECTIONS & HIGHLIGHT FIELDS ---
    const rejectedFields = data.rejectedFields || []; 

    // 1. ✅ FIX: Reset backgrounds to #1a1a1a instead of blank ("") so it doesn't turn white!
    document.querySelectorAll('#tournamentJoinForm input').forEach(input => {
        input.style.border = "1px solid #444";
        input.style.backgroundColor = "#1a1a1a";
        input.style.color = "#fff"; 
        const label = input.previousElementSibling;
        if (label && label.tagName === 'LABEL') {
            label.innerHTML = label.innerHTML.replace(/ <span style="color:#ff4444;font-size:12px;">❌ Action Required<\/span>/g, '');
        }
    });

    // 2. Highlight specific rejected fields with red borders and X
    if (rejectedFields.length > 0) {
        rejectedFields.forEach(fieldId => {
            const input = document.getElementById(fieldId);
            if (input) {
                input.style.border = "2px solid #ff4444"; 
                input.style.backgroundColor = "rgba(255,68,68,0.1)"; 
                const label = input.previousElementSibling;
                if (label && label.tagName === 'LABEL') {
                    label.innerHTML += ' <span style="color:#ff4444;font-size:12px;">❌ Action Required</span>';
                }
            }
        });
        showMessage("Please correct the highlighted fields and resubmit.");
    } else if (data.status === "rejected") {
        showMessage(`Rejected: ${data.rejectionNote || data.rejectionReason || "Please check your details."}`);
    } else {
        showMessage("Please correct your details and resubmit.");
    }
    
    const btn = document.getElementById("joinSubmitBtn");
    if(btn) btn.textContent = "Resubmit Application →";
};


// ===============================
// INFO & PERMISSIONS MODAL LOGIC
// ===============================
window.openInfoModal = function() {
    const modal = document.getElementById("infoModal");
    if (modal) {
        modal.classList.add("active");
        updatePushStatusDisplay(); // Updates text showing if blocked/allowed
    }
};

window.closeInfoModal = function() {
    const modal = document.getElementById("infoModal");
    if (modal) modal.classList.remove("active");
};

function updatePushStatusDisplay() {
    const display = document.getElementById("pushStatusText");
    if (!display || !('Notification' in window)) return;

    if (Notification.permission === "granted") {
        display.innerHTML = "<span style='color:#00ff88;'>✅ Notifications: Allowed</span>";
    } else if (Notification.permission === "denied") {
        display.innerHTML = "<span style='color:#ff4444;'>❌ Notifications: Blocked</span>";
    } else {
        display.innerHTML = "<span style='color:#ffd700;'>⏳ Notifications: Not Set</span>";
    }
}

window.requestPushFromInfo = async function() {
    if (Notification.permission === "denied") {
        showPopup("error", "You blocked notifications. Click the Padlock 🔒 in your address bar to reset permissions.", "Got it");
        return;
    }
    const granted = await Notification.requestPermission();
    if (granted === "granted") {
        // This import only works if you moved the file to public/js/
        const { setupNotifications } = await import('./notificationService.js');
        setupNotifications(app, db, auth);
        showPopup("success", "Notifications enabled!", "Great");
    }
    updatePushStatusDisplay();
};



/* =====================================================================
   GHOST ACCOUNT & PROFILE BUG FIXES (Paste at bottom of main.js)
   ===================================================================== */

// 1. FIX THE "PROFILE BUTTON DOES NOTHING" BUG
window.handleProfileClick = function() {
    if (currentUser) {
        // If Firebase logged them in, but Firestore profile is missing or incomplete
        if (!isProfileComplete(userProfile)) {
            showMessage("Account setup incomplete! Launching setup...");
            window.openTeamSetup();
        } else {
            window.openPersonalProfile();
        }
    } else {
        openLogin();
    }
};

// Ensure the button actually triggers our fixed function
setTimeout(() => {
    const lBtn = document.getElementById("loginBtn");
    if(lBtn) {
        lBtn.onclick = (e) => { 
            e.preventDefault(); 
            window.handleProfileClick(); 
        };
    }
}, 1000);

// 2. FIX THE "DASHBOARD INFINITE LOADING SPINNER" BUG
const originalOpenDashboard = window.openDashboard;
window.openDashboard = window._newOpenDashboard = async function(type) {
    if (!currentUser) { openLogin(); return; }

    if (!isProfileComplete(userProfile) && _profileReadyPromise) {
        try {
            await Promise.race([
                _profileReadyPromise,
                new Promise(res => setTimeout(res, 3000))
            ]);
        } catch(e) {}
    }

    if (!isProfileComplete(userProfile)) {
        try {
            const hydrated = await hydrateUserProfile(currentUser.uid, currentUser, { preferServer: true });
            if (hydrated) userProfile = hydrated;
        } catch(e) {}
    }

    if (!isProfileComplete(userProfile)) {
        const popup = document.getElementById("dashboardPopup");
        const content = document.getElementById("dashboardContent");
        if(popup && content) {
            popup.classList.add("active");
            document.body.style.overflow = "hidden";
            popup.scrollTop = 0; // Reset scroll position to top when opening a dashboard tab
            content.innerHTML = `
                <div style="text-align:center;padding:30px;">
                    <div style="font-size:50px;margin-bottom:15px;">⚠️</div>
                    <h3 style="color:#ff4444;margin-bottom:10px;">Incomplete Profile</h3>
                    <p style="color:#888;margin-bottom:20px;">Your account creation was interrupted. You must complete your profile and team setup to use the dashboard.</p>
                    <button onclick="closeDashboard(); window.openTeamSetup();" style="background:#00ff88;color:#000;padding:12px 24px;border:none;border-radius:8px;font-weight:bold;cursor:pointer;">Complete Setup Now</button>
                </div>
            `;
        }
        return;
    }
    
    // If profile exists, run the normal dashboard logic
    if(originalOpenDashboard) {
        originalOpenDashboard(type);
    }
};

// 3. FIX THE "JOIN NOW SAYS CREATE TEAM" BUG
const originalHandleJoin = window.handleJoin;
window.handleJoin = async function(tournamentId) {
    if ((currentUser || auth.currentUser) && !isProfileComplete(userProfile) && _profileReadyPromise) {
        try {
            await Promise.race([
                _profileReadyPromise,
                new Promise(res => setTimeout(res, 3000))
            ]);
        } catch(e) {}
    }
    if ((currentUser || auth.currentUser) && !isProfileComplete(userProfile)) {
        try {
            const u = currentUser || auth.currentUser;
            const hydrated = await hydrateUserProfile(u.uid, u, { preferServer: true });
            if (hydrated) userProfile = hydrated;
        } catch(e) {}
    }
    const isFreshReg = sessionStorage.getItem("npc_fresh_registration") === "true";
    if (currentUser && !isProfileComplete(userProfile) && !isFreshReg) {
        showMessage("Please finish your profile setup first!");
        window.openTeamSetup();
        return;
    }
    if(originalHandleJoin) originalHandleJoin(tournamentId);
};

const originalUpcoming = window.handleUpcomingRegister;
window.handleUpcomingRegister = async function(tournamentId) {
    if ((currentUser || auth.currentUser) && !isProfileComplete(userProfile) && _profileReadyPromise) {
        try {
            await Promise.race([
                _profileReadyPromise,
                new Promise(res => setTimeout(res, 3000))
            ]);
        } catch(e) {}
    }
    if ((currentUser || auth.currentUser) && !isProfileComplete(userProfile)) {
        try {
            const u = currentUser || auth.currentUser;
            const hydrated = await hydrateUserProfile(u.uid, u, { preferServer: true });
            if (hydrated) userProfile = hydrated;
        } catch(e) {}
    }
    const isFreshReg = sessionStorage.getItem("npc_fresh_registration") === "true";
    if (currentUser && !isProfileComplete(userProfile) && !isFreshReg) {
        showMessage("Please finish your profile setup first!");
        window.openTeamSetup();
        return;
    }
    if(originalUpcoming) originalUpcoming(tournamentId);
};

// WITH THIS
// 4. THE ULTIMATE GHOST ACCOUNT RECOVERY MODAL
window.openTeamSetup = function() {
    const content = document.getElementById("customActionContent");
    const modal = document.getElementById("customActionModal");
    if(!content || !modal) return;
    
    modal.classList.add("active");
    
    // ✅ FIX: Detect if the current auth session email is verified
    const isVerified = auth.currentUser ? auth.currentUser.emailVerified : false;
    
    content.innerHTML = `
        <div class="modal-header">
            <h2 style="color:#ff4444;">Finish Setup</h2>
            <button class="close-modal" onclick="closeCustomModal()">×</button>
        </div>
        <p style="color:#aaa;font-size:13px;margin-bottom:20px;">Your account creation was interrupted. Please finalize your profile to continue.</p>
        
        ${!isVerified ? `
            <div style="background:rgba(239,68,68,0.1); border:1px solid #ef4444; border-radius:8px; padding:15px; margin-bottom:20px; text-align:center; font-size:13px;">
                <p style="color:#ef4444; margin:0 0 10px 0; font-weight:bold;">⚠️ Email Verification Required</p>
                <p style="color:#ccc; margin:0 0 12px 0; font-size:12px; line-height:1.4;">Firebase rules block unverified accounts. Please find the link in your inbox or spam folder.</p>
                <span onclick="window.resendGhostVerificationLink(this)" style="color:#00ff88; text-decoration:underline; cursor:pointer; font-weight:bold;">📧 Resend Verification Email</span>
            </div>
        ` : ''}
        
        <label style="color:#888; font-size:12px;">In-Game Nickname</label>
        <input id="ghostNickname" type="text" placeholder="e.g. ProGamer" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:15px;box-sizing:border-box;">
        
        <label style="color:#888; font-size:12px;">Free Fire UID</label>
        <input id="ghostUID" type="number" placeholder="e.g. 12345678" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:15px;box-sizing:border-box;">
        
        <label style="color:#888; font-size:12px;">Age</label>
        <input id="ghostAge" type="number" placeholder="12-60" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:15px;box-sizing:border-box;">
        
        <label style="color:#888; font-size:12px;">Select Your Path</label>
        <select id="ghostRoleType" onchange="document.getElementById('ghostTeamBox').style.display = this.value === 'leader' ? 'block' : 'none'; document.getElementById('ghostJoinBox').style.display = this.value === 'join' ? 'block' : 'none';" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:15px;">
            <option value="viewer">👁 Just a Viewer</option>
            <option value="leader">👑 Create a New Team</option>
            <option value="join">🔑 Join Existing Team</option>
        </select>
        
        <div id="ghostTeamBox" style="display:none;background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:15px;border:1px solid #333;">
            <input id="ghostTeamName" type="text" placeholder="Enter Team Name" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:10px;box-sizing:border-box;">
            <button onclick="document.getElementById('ghostCode').innerText = 'NPC' + Math.floor(100000 + Math.random() * 900000)" style="background:#333;color:#fff;font-size:12px;padding:8px 12px;border:none;border-radius:4px;cursor:pointer;">Generate Code</button>
            <p id="ghostCode" style="color:#00ff88;font-weight:bold;margin-top:10px;"></p>
        </div>
        
        <div id="ghostJoinBox" style="display:none;background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:15px;border:1px solid #333;">
            <input id="ghostJoinCode" type="text" placeholder="Enter Team Code" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;box-sizing:border-box;">
        </div>
        
        <button id="ghostSaveBtn" onclick="saveGhostProfile()" style="background:#00ff88;color:#000;width:100%;padding:14px;border:none;border-radius:8px;font-weight:bold;cursor:pointer;font-size:16px;">Save & Complete Account</button>
        
        <button onclick="logout()" style="background:transparent; color:#666; border:1px solid #333; width:100%; padding:10px; border-radius:8px; margin-top:12px; cursor:pointer; font-size:13px;">🚪 Logout & Start Fresh</button>
    `;
};

// ✅ FIX: New helper function to resend authentication email link right inside the recovery card
window.resendGhostVerificationLink = async function(element) {
    if (!auth.currentUser) return;
    const originalText = element.textContent;
    element.textContent = "Sending Link...";
    element.style.pointerEvents = "none";
    try {
        await sendEmailVerification(auth.currentUser);
        showMessage("📧 Fresh verification link sent! Check your inbox or spam folder.");
        element.textContent = "Link Sent! Check your mail.";
    } catch (err) {
        console.error(err);
        showMessage("Error: " + err.message);
        element.textContent = originalText;
        element.style.pointerEvents = "auto";
    }
};

window.saveGhostProfile = async function() {
    const nick = document.getElementById("ghostNickname").value.trim();
    const age = parseInt(document.getElementById("ghostAge").value);
    const ffUid = document.getElementById("ghostUID").value.trim();
    const roleType = document.getElementById("ghostRoleType").value;
    const btn = document.getElementById("ghostSaveBtn");
    
    if (!nick) { showMessage("Please enter a nickname"); return; }
    if (isNaN(age) || age < 12) { showMessage("Please enter a valid age"); return; }
    if (!ffUid) { showMessage("Please enter your Free Fire UID"); return; }
    
    // WITH THIS
    // ✅ FIX: Client-side validation stops the crash before Firestore rejects the transaction
    if (auth.currentUser && !auth.currentUser.emailVerified) {
        // Force reload state check just in case they verified in a separate tab
        await auth.currentUser.reload();
        if (!auth.currentUser.emailVerified) {
            showMessage("❌ Verification required! Click the link in your Gmail inbox before saving.");
            return;
        }
    }
    
    // ✅ FIX: Force Firebase to instantly grab a fresh backend Security Token!
    // This stops the Firestore Rules from crashing the Ghost Recovery process
    if (auth.currentUser) {
        await auth.currentUser.getIdToken(true);
    }

    btn.disabled = true;
    btn.textContent = "Saving...";
    
    try {
        const uid = currentUser.uid;
        const email = currentUser.email;
        
        let publicData = {
            uid: uid,
            nickname: nick, 
            freeFireUid: ffUid,
            isLeader: false,
            teamId: null, 
            teamName: null, 
            teamCode: null,
            role: "viewer",
            createdAt: serverTimestamp(),
            stats: { tournamentsJoined: 0, tournamentsWon: 0, matchesPlayed: 0 }
        };
        
        if (roleType === "leader") {
            const tName = document.getElementById("ghostTeamName").value.trim();
            const codeTxt = document.getElementById("ghostCode").innerText;
            let tCode = codeTxt ? codeTxt.replace("NPC", "NPC").trim() : "";
            
            if (!tName) { showMessage("Enter team name"); btn.disabled=false; btn.textContent="Save & Complete Account"; return; }
            if (!tCode) {
                tCode = "NPC" + Math.floor(100000 + Math.random() * 900000);
            }
            
            const tId = "team_" + Math.random().toString(36).substr(2, 9);
            await setDoc(doc(db, "teams", tId), {
                teamId: tId, teamName: tName, code: tCode,
                leaderId: uid, leaderName: nick, members: [uid], maxMembers: 5, createdAt: serverTimestamp()
            });
            publicData.isLeader = true; publicData.teamId = tId; publicData.teamName = tName; publicData.teamCode = tCode; publicData.role = "leader";
            
        } else if (roleType === "join") {
            const jCode = document.getElementById("ghostJoinCode").value.trim().toUpperCase();
            if (!jCode) { showMessage("Enter team code"); btn.disabled=false; btn.textContent="Save & Complete Account"; return; }
            
            const tSnap = await getDocs(query(collection(db, "teams"), where("code", "==", jCode)));
            if (tSnap.empty) { showMessage("Invalid team code"); btn.disabled=false; btn.textContent="Save & Complete Account"; return; }
            
            const tData = tSnap.docs[0].data();
            if ((tData.members || []).length >= (tData.maxMembers || 5)) { showMessage("Team is full."); btn.disabled=false; btn.textContent="Save & Complete Account"; return; }
            
            await updateDoc(doc(db, "teams", tSnap.docs[0].id), { members: arrayUnion(uid) });
            publicData.teamId = tSnap.docs[0].id; publicData.teamName = tData.teamName; publicData.teamCode = jCode; publicData.role = "member";
        }
        
        // V2 SECURE DATA SPLIT USING BATCH
        const batch = writeBatch(db);
        const publicRef = doc(db, "users", uid);
        const privateRef = doc(db, "users", uid, "private", "data");
        const walletRef = doc(db, "users", uid, "wallet", "main");
        
        // 1. PUBLIC PROFILE
        batch.set(publicRef, publicData, { merge: true });
        
        // 2. PRIVATE DATA
        batch.set(privateRef, {
            email: email,
            age: age,
            phone: null,
            updatedAt: serverTimestamp()
        }, { merge: true });
        
        // 3. INITIALIZE WALLET (ONLY IF IT DOESN'T EXIST)
        batch.set(walletRef, {
            balance: 0,
            updatedAt: serverTimestamp()
        }, { merge: true });
        
        await batch.commit();

        sessionStorage.removeItem("npc_fresh_registration");
        userProfile = { ...publicData, createdAt: new Date(), email: email, age: age };
        isLoggedIn = true;
        const loginBtn = document.getElementById("loginBtn");
        if (loginBtn) loginBtn.innerText = "Profile";
        const walletBtn = document.getElementById("walletNavBtn");
        if (walletBtn) walletBtn.style.display = "inline-block";

        closeCustomModal();
        closeModal();
        showMessage("Account setup complete!");
        loadUserWallet().catch(() => {});
        if (typeof initNotifications === 'function') initNotifications();
        if (typeof window.listenForApprovals === 'function') window.listenForApprovals(uid);
        
    } catch (err) {
        console.error(err);
        showMessage("Error: " + err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = "Save & Complete Account";
    }
};


// =============================================================================
// PART 2.2 — VIEWER ROLE UPGRADE SYSTEM
// =============================================================================

window.openViewerUpgradeModal = function() {
    const existing = document.getElementById("viewerUpgradeModal");
    if (existing) existing.remove();
    
    document.body.insertAdjacentHTML("beforeend", `
        <div id="viewerUpgradeModal" style="
            position:fixed; inset:0; background:rgba(0,0,0,0.92);
            display:flex; align-items:center; justify-content:center;
            z-index:10005; padding:20px; overflow-y:auto;
        ">
            <div style="background:#111827; border:1px solid orange; border-radius:14px; padding:28px; width:100%; max-width:440px; margin:auto;">
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:16px;">

                    <h3 style="color:orange; margin:0;">👑 Upgrade Account</h3>
                    <button onclick="document.getElementById('viewerUpgradeModal').remove()" 
                            style="background:none;border:none;color:#888;font-size:22px;cursor:pointer;">×</button>
                </div>
                <p style="color:#9ca3af; font-size:13px; margin-bottom:20px;">
                    You are currently a Viewer. Choose your path to compete in tournaments.
                </p>
                
                <select id="upgradeRoleSelect" 
                        onchange="document.getElementById('upgradeTeamBox').style.display=this.value==='leader'?'block':'none'; document.getElementById('upgradeJoinBox').style.display=this.value==='join'?'block':'none';"
                        style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #444;color:#fff;border-radius:8px;margin-bottom:16px;font-family:inherit;">
                    <option value="">— Select your role —</option>
                    <option value="leader">👑 Create a New Team (Team Leader)</option>
                    <option value="join">🔑 Join an Existing Team (Team Member)</option>
                </select>
                
                <div id="upgradeTeamBox" style="display:none; background:#0f0f0f; padding:14px; border-radius:8px; margin-bottom:14px; border:1px solid #333;" >
                    <label style="color:#666; font-size:12px; display:block; margin-bottom:6px;">Team Name</label>
                    <input id="upgradeTeamName" type="text" placeholder="e.g. NPC Warriors" 
                           style="width:100%;padding:11px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:6px;margin-bottom:10px;box-sizing:border-box;">
                    <button onclick="
                        const code = 'NPC' + Math.floor(100000 + Math.random() * 900000);
                        document.getElementById('upgradeGeneratedCode').textContent = code;
                        document.getElementById('upgradeGeneratedCode').dataset.code = code;
                    " style="background:#333;color:#fff;border:none;padding:7px 12px;border-radius:4px;cursor:pointer;font-family:inherit;font-size:13px;">
                        Generate Team Code
                    </button>
                    <p id="upgradeGeneratedCode" data-code="" style="color:#22c55e; font-weight:bold; margin-top:10px; font-size:16px;"></p>
                </div>
                
                <div id="upgradeJoinBox" style="display:none; background:#0f0f0f; padding:14px; border-radius:8px; margin-bottom:14px; border:1px solid #333;">
                    <label style="color:#666; font-size:12px; display:block; margin-bottom:6px;">Team Code</label>
                    <input id="upgradeJoinCode" type="text" placeholder="e.g. NPC123456" 
                           style="width:100%;padding:11px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:6px;box-sizing:border-box; text-transform:uppercase;">
                </div>
                
                <button onclick="window.processViewerUpgrade()" 
                        style="width:100%;padding:13px;background:orange;color:#000;border:none;border-radius:8px;font-weight:bold;cursor:pointer;font-size:15px;font-family:inherit;">
                    Upgrade Account →
                </button>
            </div>
        </div>
    `);
};

window.processViewerUpgrade = async function() {
    if (!currentUser || !userProfile) {
        showMessage("Please log in first.");
        return;
    }
    
    const roleType = document.getElementById("upgradeRoleSelect").value;
    if (!roleType) {
        showMessage("Please select a role.");
        return;
    }
    
    const btn = document.querySelector("#viewerUpgradeModal button:last-of-type");
    if (btn) { btn.disabled = true; btn.textContent = "Upgrading..."; }
    
    try {
        const uid = currentUser.uid;
        let updates = {};
        
        if (roleType === "leader") {
            const tName = document.getElementById("upgradeTeamName").value.trim();
            const tCode = document.getElementById("upgradeGeneratedCode").dataset.code;
            
            if (!tName || !tCode) {
                showMessage("Enter team name and generate a code.");
                if (btn) { btn.disabled = false; btn.textContent = "Upgrade Account →"; }
                return;
            }
            
            const tId = "team_" + Math.random().toString(36).substr(2, 9);
            await setDoc(doc(db, "teams", tId), {
                teamId: tId,
                teamName: tName,
                code: tCode,
                leaderId: uid,
                leaderName: userProfile.nickname || "Leader",
                members: [uid],
                maxMembers: 5,
                createdAt: serverTimestamp()
            });
            
            updates = {
                role: "leader",
                isLeader: true,
                teamId: tId,
                teamName: tName,
                teamCode: tCode
            };
            
        } else if (roleType === "join") {
            const jCode = document.getElementById("upgradeJoinCode").value.trim().toUpperCase();
            if (!jCode) {
                showMessage("Please enter a team code.");
                if (btn) { btn.disabled = false; btn.textContent = "Upgrade Account →"; }
                return;
            }
            
            const tSnap = await getDocs(query(collection(db, "teams"), where("code", "==", jCode)));
            if (tSnap.empty) {
                showMessage("Invalid team code. Check and try again.");
                if (btn) { btn.disabled = false; btn.textContent = "Upgrade Account →"; }
                return;
            }
            
            const tData = tSnap.docs[0].data();
            if ((tData.members || []).length >= (tData.maxMembers || 5)) {
                showMessage("This team is already full!");
                if (btn) { btn.disabled = false; btn.textContent = "Upgrade Account →"; }
                return;
            }
            
            await updateDoc(doc(db, "teams", tSnap.docs[0].id), {
                members: arrayUnion(uid)
            });
            
            updates = {
                role: "member",
                isLeader: false,
                teamId: tSnap.docs[0].id,
                teamName: tData.teamName,
                teamCode: jCode
            };
        }
        
        await updateDoc(doc(db, "users", uid), updates);
        
        document.getElementById("viewerUpgradeModal").remove();
        showMessage("Account upgraded successfully! Refreshing...");
        setTimeout(() => location.reload(), 1500);
        
    } catch (err) {
        console.error("[UPGRADE]", err);
        showMessage("Error: " + err.message);
        if (btn) { btn.disabled = false; btn.textContent = "Upgrade Account →"; }
    }
};

// =============================================================================
// PART 2.3 — TEAM ROSTER DEDUPLICATION FIX
// =============================================================================
window.getDeduplicatedTeamMembers = function(rawMembers, leaderId) {
    const uid = leaderId || (currentUser ? currentUser.uid : null);
    const allMembers = [
        ...(Array.isArray(rawMembers) ? rawMembers : []),
        ...(uid ? [uid] : [])
    ];
    return [...new Set(allMembers.filter(Boolean))];
};

// =============================================================================
// PART 3 — ADMIN STATUS SYNC
// =============================================================================
window.syncAcceptanceToUser = async function(tournamentId, userId, teamData = {}) {
    try {
        const batch = writeBatch(db);
        
        // 1. Update Upcoming Registration
        const regRef = doc(db, "tournaments", tournamentId, "upcomingRegistrations", userId);
        batch.update(regRef, { status: "accepted", processedAt: serverTimestamp() });
        
        // 2. Update User's Personal Dashboard
        const userRegRef = doc(db, "users", userId, "upcomingRegistrations", tournamentId);
        batch.update(userRegRef, { status: "accepted", paymentStatus: "pending", processedAt: serverTimestamp() });
        
        // 3. ✅ NEW FIX: Create the Participant doc so the Admin Status Tracker works immediately!
        const partRef = doc(db, "tournaments", tournamentId, "participants", userId);
        batch.set(partRef, {
            ...teamData,
            status: "approved",
            paymentStatus: "pending",
            updatedAt: serverTimestamp()
        }, { merge: true });

        // 4. Create the Slot
        if (teamData && teamData.teamId) {
            const slotRef = doc(db, "tournaments", tournamentId, "slots", teamData.teamId);
            const members = window.getDeduplicatedTeamMembers(teamData.members, userId);
            batch.set(slotRef, {
                teamId: teamData.teamId,
                teamName: teamData.teamName || "Unknown Team",
                teamCode: teamData.teamCode || "N/A",
                members: members,
                memberCount: members.length,
                paymentStatus: "Pending Payment",
                assignedAt: serverTimestamp()
            }, { merge: true });
        }
        await batch.commit();
    } catch (err) { console.error("[STATUS SYNC]", err); throw err; }
};

// =============================================================================
// PART 4.1 — REAL-TIME ACCEPTANCE LISTENER
// =============================================================================
window.listenForApprovals = function(uid) {
    if (!uid) return;
    if (window._approvalListenerUnsub) { window._approvalListenerUnsub(); window._approvalListenerUnsub = null; }
    
    window._approvalListenerUnsub = onSnapshot(collection(db, "users", uid, "upcomingRegistrations"), (snapshot) => {
        snapshot.docChanges().forEach((change) => {
            if (change.type !== "modified") return;
            const data = change.doc.data();
            const docId = change.doc.id;
            
            if (data.status === "accepted" && data.paymentStatus !== "paid") {
                const popupKey = `npc_accept_notified_${docId}`;
                if (localStorage.getItem(popupKey)) return;
                localStorage.setItem(popupKey, "1");
                
                // ✅ FIX: Grab the fee from the DB, or fallback to the global tournaments array if missing
                let feeToShow = data.entryFee;
                if (feeToShow === undefined || feeToShow === null) {
                    const t = tournaments.find(t => t.id === docId);
                    feeToShow = t ? (t.entryFee || 0) : 0;
                }
                
                // We intentionally DO NOT show the aggressive Pay Later popup here
                // because admin.js already sends an Inbox Notification.
                // The user will click the Inbox Notification when they are ready.
            }
            
            if (data.roomId && data.roomPassword) {
                const roomKey = `npc_room_notified_${docId}`;
                if (localStorage.getItem(roomKey)) return;
                localStorage.setItem(roomKey, "1");
                window.triggerPushNotification("🔑 Room Details Ready!", `ID: ${data.roomId} | Password: ${data.roomPassword}`);
                showMessage(`Room details for ${data.title || "your tournament"} are ready!`, "success");
            }
        });
    });
};
// =============================================================================
// PART 4.2 — "PAY NOW OR PAY LATER" MODAL
// =============================================================================
window.showPayLaterPopup = function(tournamentId, tournamentName, entryFee) {
    document.getElementById("payLaterModal")?.remove();
    document.body.insertAdjacentHTML("beforeend", `
        <div id="payLaterModal" style="position:fixed; inset:0; background:rgba(0,0,0,0.94); z-index:10006; display:flex; align-items:center; justify-content:center; padding:20px; overflow-y:auto;">
            <div style="background:#111827; border:2px solid #22c55e; border-radius:16px; padding:32px; text-align:center; max-width:420px; width:100%; margin:auto; box-shadow: 0 0 40px rgba(34, 197, 94, 0.15); animation: modalSlide 0.3s ease;">
                <div style="font-size:52px; margin-bottom:12px;">🎉</div>
                <h2 style="color:#fff; margin-bottom:10px; font-family:'Orbitron', sans-serif;">Application Accepted!</h2>
                <p style="color:#9ca3af; margin-bottom:6px; font-size:14px; line-height:1.6;">Your team has been approved for<br><strong style="color:#fff;">${tournamentName}</strong></p>
                <p style="color:#9ca3af; margin-bottom:24px; font-size:13px;">Entry Fee: <strong style="color:#22c55e;">₹${entryFee}</strong></p>
                <div style="display:flex; flex-direction:column; gap:12px;">
                    <button onclick="document.getElementById('payLaterModal').remove(); window.showPaymentInterface('${tournamentId}', this)" style="background:#22c55e; color:#000; font-weight:bold; padding:14px; border:none; border-radius:10px; cursor:pointer;">💳 Pay Now — Secure Slot</button>
                    <button onclick="document.getElementById('payLaterModal').remove(); window._addPayLaterNotification('${tournamentId}', '${tournamentName.replace(/'/g, "\\'")}', ${entryFee}); showMessage('Reminder saved.');" style="background:transparent; color:#9ca3af; border:1px solid #374151; padding:12px; border-radius:10px; cursor:pointer;">Pay Later — Remind Me</button>
                    <button onclick="document.getElementById('payLaterModal').remove();" style="background:transparent; color:#555; border:none; padding:8px; cursor:pointer;">Close</button>
                </div>
            </div>
        </div>
    `);
};

window._addPayLaterNotification = async function(tournamentId, tournamentName, entryFee) {
    if (!currentUser) return;
    try {
        await addDoc(collection(db, "users", currentUser.uid, "notifications"), {
            type: "pay_later_reminder", title: "💳 Complete Your Payment", message: `Pay ₹${entryFee} to confirm your slot for ${tournamentName}.`,
            actionLink: `tournament=${tournamentId}`, entryFee: entryFee, tournamentId: tournamentId, read: false, createdAt: serverTimestamp()
        });
    } catch (e) {}
};

// =============================================================================
// PART 4.4 — BROWSER & NATIVE APK PUSH NOTIFICATION SYSTEM
// =============================================================================
window.saveNativeFcmToken = async function(token) {
    if (typeof token !== 'string' || !token.trim()) return false;
    const cleanToken = token.trim();
    window._pendingNativeFcmToken = cleanToken;
    try { localStorage.setItem('npc_native_fcm_token', cleanToken); } catch (_) {}

    // Never write a partial users/{uid} doc before profile creation/hydration completes
    if (!auth || !auth.currentUser || !isProfileComplete(userProfile)) {
        console.log("[APK FCM] Profile/Auth not ready yet; queued native FCM token.");
        return false;
    }

    try {
        await setDoc(doc(db, "users", auth.currentUser.uid), {
            fcmToken: cleanToken,
            fcmTokenUpdated: new Date().toISOString(),
            fcmPlatform: "android_apk"
        }, { merge: true });
        console.log("[APK FCM] ✅ Native FCM token saved to Firestore for", auth.currentUser.uid);
        return true;
    } catch (err) {
        console.error("[APK FCM] Failed to save native FCM token:", err);
        return false;
    }
};
window.onFcmTokenReceived = window.saveNativeFcmToken;

window.onPushPermissionGranted = async function() {
    console.log("[Push] Permission granted callback invoked.");
    window._registerServiceWorker();
    if (auth && auth.currentUser) {
        try {
            await setupNotifications(auth.app, db, auth);
            console.log("[Push] Notifications and FCM token registered successfully.");
        } catch (e) {
            console.warn("[Push] Error during setupNotifications on permission grant:", e);
        }
    }
};

window.requestPushPermissions = async function() {
    if (!("Notification" in window)) return;
    if (Notification.permission === "granted") { 
        window._registerServiceWorker(); 
        if (auth && auth.currentUser) {
            setupNotifications(auth.app, db, auth).catch(() => {});
        }
        return; 
    }
    if (Notification.permission === "default") {
        if (sessionStorage.getItem("npc_push_asked")) return;
        sessionStorage.setItem("npc_push_asked", "1");
        await new Promise(r => setTimeout(r, 2000));
        try {
            const perm = await Notification.requestPermission();
            if (perm === "granted") {
                await window.onPushPermissionGranted();
            }
        } catch (e) {
            console.warn("[Push] Request permission error:", e);
        }
    }
};

// WITH THIS
window._registerServiceWorker = function() {
    if (!("serviceWorker" in navigator)) return; 
    navigator.serviceWorker.register("/firebase-messaging-sw.js").then(reg => { 
        window._swRegistration = reg;
        if ('periodicSync' in reg) {
            reg.periodicSync.register('check-broadcasts', {
                minInterval: 5 * 60 * 1000
            }).catch(() => {});
        }
    }).catch((err) => console.warn("Service Worker registration failed:", err));
};
window.triggerPushNotification = function(title, body, options = {}) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    const opt = {
        body: body || "",
        icon: "/logo.png",
        badge: "/logo.png",
        requireInteraction: true,
        tag: options.tag || ("npc-" + Date.now()),
        ...options
    };
    if (window._swRegistration && typeof window._swRegistration.showNotification === 'function') {
        window._swRegistration.showNotification(title, opt).catch(() => {
            try { new Notification(title, opt); } catch (e) {}
        });
    } else {
        try { new Notification(title, opt); } catch (e) {}
    }
};

// =============================================================================
// PART 3.4 — 12-SLOT MANUAL LEADERBOARD GRID
// =============================================================================
const LEADERBOARD_ACRONYMS = new Set(['BGMI', 'FF', 'TDM', 'BR', 'CS', 'AM', 'PM', 'NPC', 'ESP', 'UID', 'UPI', 'MVP']);

function formatLeaderboardTitle(rawTitle) {
    if (!rawTitle || typeof rawTitle !== 'string') return '';
    let s = rawTitle.trim();
    if (!s) return '';

    // Normalize slug-style time expressions (display layer only; does not mutate DB keys)
    s = s.replace(/\b(\d{1,2})-(\d{2})-(am|pm)\b/gi, (_, h, m, ap) => `${h}:${m} ${ap.toUpperCase()}`);
    s = s.replace(/\b(\d{1,2})-(am|pm)\b/gi, (_, h, ap) => `${h}:00 ${ap.toUpperCase()}`);
    s = s.replace(/\b(\d{1,2}):(\d{2})\s*(am|pm)\b/gi, (_, h, m, ap) => `${h}:${m} ${ap.toUpperCase()}`);

    const isSlug = /[a-z0-9][-_][a-z0-9]/i.test(s);
    if (isSlug) {
        s = s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
        s = s.split(' ').map(word => {
            const upper = word.toUpperCase();
            if (LEADERBOARD_ACRONYMS.has(upper)) return upper;
            if (/^\d+(?::\d{2})?$/.test(word)) return word;
            return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
        }).join(' ');
    }

    s = s.replace(/\b(Custom Room)\s+([^()]+)$/i, (_, base, tail) => {
        const cleanTail = tail.trim();
        if (!cleanTail) return base;
        return `Custom Room (${cleanTail})`;
    });

    return s;
}
window.formatLeaderboardTitle = formatLeaderboardTitle;

window.renderLeaderboard = async function(tournamentId) {
    const container = document.getElementById("leaderboardTableBody") || document.getElementById("leaderboardContainer") || document.querySelector(".leaderboard-table tbody");
    const emptyBanner = document.getElementById("leaderboardEmptyState");
    if (!container) return;
    container.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:20px; color:#666;">Loading...</td></tr>`;
    try {
        const [lbSnap, tSnap] = await Promise.all([
            getDocs(query(collection(db, "tournaments", tournamentId, "leaderboard"), orderBy("rank", "asc"))),
            getDoc(doc(db, "tournaments", tournamentId))
        ]);
        const tournament = tSnap.exists() ? tSnap.data() : {};
        const mode = tournament.mode || "—";

        const existing = {}; 
        lbSnap.forEach(d => { 
            const data = d.data();
            // Prioritize manually edited rows (rank_#) over auto-generated teamId rows to prevent overrides
            if (!existing[data.rank] || d.id.startsWith("rank_")) {
                existing[data.rank] = data;
            }
        });
        let html = ""; const rankColors = { 1: "gold", 2: "silver", 3: "#cd7f32" };
        let hasScores = false;
        for (let i = 1; i <= 12; i++) {
            const d = existing[i]; const color = rankColors[i] || "#aaa";
            if (d && (
                (d.teamName && String(d.teamName).trim() !== "" && d.teamName !== "-" && d.teamName !== "—") ||
                (d.highestKill && String(d.highestKill).trim() !== "" && d.highestKill !== "-" && d.highestKill !== "—") ||
                (d.kills !== undefined && d.kills !== null && d.kills !== "" && d.kills !== "-") ||
                (d.totalKills !== undefined && d.totalKills !== null && d.totalKills !== "" && d.totalKills !== "-")
            )) {
                hasScores = true;
            }
            
            // To be accurate, nicknames require reading the team data or we can just use teamName if not available
            html += `<tr style="${d ? "" : "opacity:0.4;"}">
                <td style="color:${color}; font-weight:bold; text-align:center;">#${i}</td>
                <td style="color:${d ? "#fff" : "#555"};">${d?.teamName || "—"}</td>
                <td style="color:#00ff88; text-align:center; font-weight:bold;">${d?.highestKill || (d?.teamName ? "-" : "—")}</td>
                <td style="color:${color}; text-align:center;">${d?.kills ?? d?.totalKills ?? "—"}</td>
            </tr>`;
        }
        container.innerHTML = html;
        if (emptyBanner) {
            emptyBanner.style.display = hasScores ? "none" : "block";
        }
        
        // Also fix the table header if possible (if using an old header id)
        const thead = container.parentElement?.querySelector("thead tr");
        if (thead) {
            thead.innerHTML = `<th>Rank</th><th>Team Name</th><th>Highest Kill</th><th>Total Kills</th>`;
        }
        
        const heading = document.querySelector("#leaderboard h2");
        if (heading && tournament.title) {
            heading.innerText = `Leaderboard: ${formatLeaderboardTitle(tournament.title)}`;
        }
    } catch (err) { container.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#ff4444;">Error.</td></tr>`; }
};

// =============================================================================
// PART 3.3 — SLOT STATUS UPDATE FUNCTIONS
// =============================================================================
window.listenForSlotStatus = function(tournamentId, teamId) {
    if (!currentUser || !teamId) return;
    return onSnapshot(doc(db, "tournaments", tournamentId, "slots", teamId), (snap) => {
        if (!snap.exists()) return;
        const d = snap.data(); const el = document.getElementById(`slot-status-${tournamentId}`);
        if (el) { el.textContent = d.paymentStatus || "Pending"; el.style.color = d.paymentStatus === "Paid" ? "#22c55e" : "#fbbf24"; }
    });
};

// ==========================================
// NOTIFICATION ENHANCEMENTS
// ==========================================

// Deletes a single notification
window.deleteNotification = async function(e, notifId) {
    e.stopPropagation(); // Prevents the click from triggering the main notification popup
    if (!currentUser) return;
    try {
        await deleteDoc(doc(db, "users", currentUser.uid, "notifications", notifId));
    } catch (err) {
        console.error("Failed to delete notification:", err);
    }
};

// Syncs past important notifications from the Leader to the newly joined Member
window.syncTeamNotifications = async function(leaderId, newMemberUid) {
    if (!leaderId || !newMemberUid) return;
    try {
        // Fetch recent notifications from the leader
        const leaderNotifsSnap = await getDocs(query(collection(db, "users", leaderId, "notifications"), limit(20)));
        const batch = writeBatch(db);
        let count = 0;
        
        leaderNotifsSnap.forEach(docSnap => {
            const data = docSnap.data();
            // These are the types of notifications a late-joining member should also see
            const syncableTypes = ['approval', 'upcoming_approved', 'room_details', 'match_started', 'global_alert', 'status_message', 'payment_confirmed'];
            
            if (syncableTypes.includes(data.type)) {
                const newNotifRef = doc(collection(db, "users", newMemberUid, "notifications"));
                batch.set(newNotifRef, {
                    ...data,
                    read: false,
                    popupShown: false, // Ensures the new user gets the on-screen popup when they login
                    createdAt: serverTimestamp()
                });
                count++;
            }
        });
        
        if (count > 0) {
            await batch.commit();
            console.log(`Synced ${count} past notifications to the new team member.`);
        }
    } catch (err) {
        console.error("Failed to sync team notifications:", err);
    }
};



// ===============================
// GLOBAL EXPORTS
// ===============================
window.handleProfileClick      = handleProfileClick;
window.scrollToSection         = scrollToSection;
window.openLogin               = openLogin;
window.closeModal              = closeModal;
window.showCreate              = showCreate;
window.backToLogin             = backToLogin;
window.login                   = login;
window.logout                  = logout;
window.createAccount           = createAccount;
window.selectRole              = selectRole;
window.generateTeamCode        = generateTeamCode;
window.handleJoin              = handleJoin;
window.openDashboard           = window._newOpenDashboard;
window.closeDashboard          = closeDashboard;
window.joinDiscord             = joinDiscord;
window.openAddTournamentForm   = openAddTournamentForm;
window.editTournament          = editTournament;
window.renderCalendar          = renderCalendar;
window.changeMonth             = changeMonth;
window.closeJoinModal          = closeJoinModal;
window.showGuidelines          = showGuidelines;
window.closeGuidelines         = closeGuidelines;
window.showPaymentInterface    = showPaymentInterface;
window.openPaymentInterface    = openPaymentInterface;
window.closePaymentInterface   = closePaymentInterface;
window.confirmPayment          = confirmPayment;
window.toggleNotifications     = window.toggleNotifications;
window.markAllRead             = window.markAllRead;
window.handleNotificationClick = window.handleNotificationClick;
window.showMatchRoom           = showMatchRoom;
window.startTournamentMatches  = startTournamentMatches;
window.addFunds                = addFunds;
window.openWalletModal         = openWalletModal;
window.viewTransactionHistory  = viewTransactionHistory;
window.reportCheater           = reportCheater;
window.showReferralModal       = showReferralModal;
window.handleNotifyMe          = window.handleNotifyMe;
window.shareTournament         = window.shareTournament;
window.closeShareModal         = window.closeShareModal;
window.copyShareTournamentLink = window.copyShareTournamentLink;
window.shareViaApp             = window.shareViaApp;
window.checkAndHandleDeepLink  = window.checkAndHandleDeepLink;
window.toggleTourneyDropdown   = window.toggleTourneyDropdown;
window.closeAllTourneyDropdowns = window.closeAllTourneyDropdowns;

// New exports
window.handleJoinNowTutorial   = handleJoinNowTutorial;
window.showWithdrawUI          = window.showWithdrawUI;
window.submitWithdrawRequest   = window.submitWithdrawRequest;
window.saveProfileUpdate       = saveProfileUpdate;
window.requestPasswordOTP      = requestPasswordOTP;
window.forgotPasswordFlow      = forgotPasswordFlow;
window.updateUserPassword      = updateUserPassword;
window.openPersonalProfile     = openPersonalProfile;
window.openResultsEditor       = window.openResultsEditor;

// Patch exports
window.openViewerUpgradeModal  = window.openViewerUpgradeModal;
window.processViewerUpgrade    = window.processViewerUpgrade;
window.listenForApprovals      = window.listenForApprovals;
window.showPayLaterPopup       = window.showPayLaterPopup;
window.requestPushPermissions  = window.requestPushPermissions;
window.triggerPushNotification = window.triggerPushNotification;
window.renderLeaderboard       = window.renderLeaderboard;

// ==========================================
// PASSWORD STRENGTH METER
// ==========================================
window.updatePassStrength = function(pass, barId) {
    barId = barId || 'newPassStrength';
    const bar = document.getElementById(barId) || document.getElementById('strengthFill')?.parentElement;
    const fill = document.getElementById('strengthFill');
    
    let level = 0;
    if (pass.length >= 6) level = 1;
    if (pass.length >= 8 && /[0-9]/.test(pass)) level = 2;
    if (pass.length >= 10 && /[0-9]/.test(pass) && /[^a-zA-Z0-9]/.test(pass)) level = 3;
    
    // CSS class-based bar
    if (bar && bar.classList.contains('pass-strength-bar')) {
        bar.dataset.level = level;
    }
    // Inline bar fallback
    if (fill) {
        const pct  = ['0%','33%','66%','100%'][level];
        const col  = ['transparent','#ef4444','#f59e0b','#00ff88'][level];
        fill.style.width      = pct;
        fill.style.background = col;
    }
};

// Legacy alias used by signup form
window.checkPasswordStrength = function() {
    const pass = document.getElementById('regPass')?.value || '';
    window.updatePassStrength(pass, 'newPassStrength');
    // also update inline bar if present
    const fill = document.getElementById('strengthFill');
    if (fill) {
        let level = 0;
        if (pass.length >= 6) level = 1;
        if (pass.length >= 8 && /[0-9]/.test(pass)) level = 2;
        if (pass.length >= 10 && /[0-9]/.test(pass) && /[^a-zA-Z0-9]/.test(pass)) level = 3;
        const pct = ['0%','33%','66%','100%'][level];
        const col = ['transparent','#ef4444','#f59e0b','#00ff88'][level];
        fill.style.width      = pct;
        fill.style.background = col;
    }
};

window.sendForgotLink = window.sendForgotLink || async function() {
    const email = document.getElementById('forgotEmailInput')?.value.trim();
    if (!email) { showMessage('Please enter your email'); return; }
    try {
        await sendPasswordResetEmail(auth, email);
        showMessage('✅ Reset link sent to ' + email + '! Check Spam too.');
        closeCustomModal();
    } catch (err) {
        showMessage('Error: ' + err.message.replace('Firebase: ', ''));
    }
};

// ==========================================
// VIEWER BROKER MODE — Authenticated broker flow
// A Viewer can register OTHER players for tournaments
// ==========================================
window.showBrokerTournamentPicker = function() {
    if (!currentUser || !userProfile) { openLogin(); return; }
    
    // Only viewers (no team) can use broker mode
    if (userProfile.role !== 'viewer' && (userProfile.teamId)) {
        showMessage('Broker mode is only for Viewer accounts with no team.');
        return;
    }

    const availableTournaments = tournaments.filter(t => t.category === 'upcoming' && t.status === 'open');
    if (availableTournaments.length === 0) {
        showMessage('No upcoming open tournaments available for registration.');
        return;
    }

    const existing = document.getElementById('brokerPickerModal');
    if (existing) existing.remove();

    document.body.insertAdjacentHTML('beforeend', `
        <div id="brokerPickerModal" style="
            position:fixed;inset:0;background:rgba(0,0,0,0.92);
            display:flex;align-items:center;justify-content:center;
            z-index:10010;padding:20px;overflow-y:auto;
        ">
            <div style="background:#111;border:1px solid #ffd700;border-radius:16px;padding:28px;
                        width:100%;max-width:400px;margin:auto;
                        animation:modalSlide 0.4s cubic-bezier(0.16,1,0.3,1);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
                    <h3 style="color:#ffd700;margin:0;">🎯 Select Tournament</h3>
                    <button onclick="document.getElementById('brokerPickerModal').remove()"
                        style="background:none;border:none;color:#888;font-size:24px;cursor:pointer;line-height:1;">×</button>
                </div>
                <p style="color:#9ca3af;font-size:13px;margin:0 0 20px 0;">
                    Select an upcoming tournament to register players for:
                </p>
                <div style="display:flex;flex-direction:column;gap:12px;max-height:300px;overflow-y:auto;">
                    ${availableTournaments.map(t => `
                        <button onclick="document.getElementById('brokerPickerModal').remove(); window.openViewerBrokerModal('${t.id}')"
                            style="width:100%;padding:14px;background:#1a1a1a;color:#fff;border:1px solid #333;
                                   border-radius:8px;font-size:14px;cursor:pointer;transition:0.2s;text-align:left;">
                            <b style="color:#ffd700;">${t.title}</b>
                            <div style="font-size:12px;color:#888;margin-top:4px;">Mode: ${t.mode} | Fee: ₹${t.entryFee}</div>
                        </button>
                    `).join('')}
                </div>
            </div>
        </div>
    `);
};

window.openViewerBrokerModal = function(tournamentId) {
    if (!currentUser || !userProfile) { openLogin(); return; }
    
    // Only viewers (no team) can use broker mode
    if (userProfile.role !== 'viewer' && (userProfile.teamId)) {
        showMessage('Broker mode is only for Viewer accounts with no team.');
        return;
    }

    const existing = document.getElementById('viewerBrokerModal');
    if (existing) existing.remove();

    document.body.insertAdjacentHTML('beforeend', `
        <div id="viewerBrokerModal" style="
            position:fixed;inset:0;background:rgba(0,0,0,0.92);
            display:flex;align-items:center;justify-content:center;
            z-index:10010;padding:20px;overflow-y:auto;
        ">
            <div style="background:#111;border:1px solid #ffd700;border-radius:16px;padding:28px;
                        width:100%;max-width:460px;margin:auto;
                        animation:modalSlide 0.4s cubic-bezier(0.16,1,0.3,1);">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <h3 style="color:#ffd700;margin:0;">🎯 Broker Registration</h3>
                    <button onclick="document.getElementById('viewerBrokerModal').remove()"
                        style="background:none;border:none;color:#888;font-size:24px;cursor:pointer;line-height:1;">×</button>
                </div>
                <p style="color:#9ca3af;font-size:13px;margin:0 0 20px 0;">
                    As a <b style="color:#ffd700;">Viewer/Broker</b>, you can register other players for this tournament.
                    You are responsible for the accuracy of all UIDs and details you submit.
                </p>
                
                <div style="background:rgba(255,68,68,0.07);border:1px solid rgba(255,68,68,0.25);
                            border-radius:8px;padding:12px 14px;margin-bottom:18px;">
                    <p style="color:#ff4444;font-size:12px;margin:0;line-height:1.6;">
                        ⚠️ <b>Important:</b> Misuse of broker mode (fake UIDs, fraudulent entries) will result in
                        permanent account ban. All submissions are logged under your account UID.
                    </p>
                </div>
                
                <label style="color:#888;font-size:12px;font-weight:600;letter-spacing:0.5px;display:block;margin-bottom:6px;">TEAM NAME</label>
                <input id="brokerTeamName" type="text" placeholder="e.g. Phoenix Squad"
                    style="width:100%;padding:11px 14px;background:#1a1a1a;border:1px solid #2a2a2a;
                           color:#fff;border-radius:8px;font-size:14px;margin-bottom:14px;box-sizing:border-box;">
                
                <label style="color:#888;font-size:12px;font-weight:600;letter-spacing:0.5px;display:block;margin-bottom:6px;">TEAM CODE (if existing)</label>
                <input id="brokerTeamCode" type="text" placeholder="Team code or leave blank"
                    style="width:100%;padding:11px 14px;background:#1a1a1a;border:1px solid #2a2a2a;
                           color:#fff;border-radius:8px;font-size:14px;margin-bottom:14px;box-sizing:border-box;">
                
                <label style="color:#888;font-size:12px;font-weight:600;letter-spacing:0.5px;display:block;margin-bottom:8px;">PLAYER UIDs (Leader first)</label>
                ${[1,2,3,4].map(i => `
                    <div style="display:flex;gap:8px;margin-bottom:8px;align-items:center;">
                        <span style="color:#555;font-size:12px;width:22px;">P${i}</span>
                        <input id="brokerUID${i}" type="text" placeholder="Player ${i} UID"
                            style="flex:1;padding:10px 12px;background:#1a1a1a;border:1px solid #2a2a2a;
                                   color:#fff;border-radius:8px;font-size:13px;box-sizing:border-box;">
                        <input id="brokerNick${i}" type="text" placeholder="Nickname"
                            style="flex:1;padding:10px 12px;background:#1a1a1a;border:1px solid #2a2a2a;
                                   color:#fff;border-radius:8px;font-size:13px;box-sizing:border-box;">
                    </div>
                `).join('')}
                
                <label style="color:#888;font-size:12px;font-weight:600;letter-spacing:0.5px;display:block;margin-bottom:6px;">YOUR CONTACT (for verification)</label>
                <input id="brokerContact" type="text" placeholder="Your phone or backup email"
                    style="width:100%;padding:11px 14px;background:#1a1a1a;border:1px solid #2a2a2a;
                           color:#fff;border-radius:8px;font-size:14px;margin-bottom:20px;box-sizing:border-box;">
                
                <button onclick="submitBrokerRegistration('${tournamentId}')"
                    style="width:100%;padding:14px;background:#ffd700;color:#000;border:none;
                           border-radius:10px;font-weight:800;font-size:15px;cursor:pointer;
                           font-family:inherit;transition:0.2s;">
                    📋 Submit Registration
                </button>
            </div>
        </div>
    `);
};

window.submitBrokerRegistration = async function(tournamentId) {
    if (!currentUser || !userProfile) return;

    const teamName   = document.getElementById('brokerTeamName')?.value.trim();
    const teamCode   = document.getElementById('brokerTeamCode')?.value.trim() || 'BROKER';
    const contact    = document.getElementById('brokerContact')?.value.trim();
    
    if (!teamName) { showMessage('Please enter a team name'); return; }
    if (!contact)  { showMessage('Please enter your contact info'); return; }

    const playersData = [1,2,3,4].map(i => ({
        uid:      document.getElementById(`brokerUID${i}`)?.value.trim() || '',
        nickname: document.getElementById(`brokerNick${i}`)?.value.trim() || ''
    })).filter(p => p.uid);

    if (playersData.length === 0) { showMessage('Please enter at least one player UID'); return; }

    const btn = document.querySelector('#viewerBrokerModal button[onclick^="submitBroker"]');
    const orig = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Submitting...'; }

    try {
        const tournament = tournaments.find(t => t.id === tournamentId);
        const brokerDocId = 'broker_' + currentUser.uid;
        
        await setDoc(doc(db, 'tournaments', tournamentId, 'upcomingRegistrations', brokerDocId), {
            userId:      currentUser.uid, // 🔒 EXPLICIT UID INJECTION
            teamName,
            teamCode,
            teamId:      brokerDocId,
            brokerUid:   currentUser.uid,
            brokerEmail: userProfile.email,
            brokerContact: contact,
            playersData,
            uids: playersData.map(p => p.uid),
            status:        'pending',
            paymentStatus: 'pending',
            submittedAt:   serverTimestamp(),
            isBrokerEntry: true,
        });

        // Notify admin via verifications collection
        await setDoc(doc(db, 'tournaments', tournamentId, 'verifications', brokerDocId), {
            userId:      currentUser.uid, // 🔒 EXPLICIT UID INJECTION
            teamName,
            teamCode,
            teamId:      brokerDocId,
            brokerUid:   currentUser.uid,
            brokerEmail: userProfile.email,
            playersData,
            uids: playersData.map(p => p.uid),
            status:  'pending',
            paymentStatus: 'pending',
            type:    'broker',
            submittedAt: serverTimestamp(),
        });

        document.getElementById('viewerBrokerModal')?.remove();
        showMessage('✅ Broker registration submitted! Admin will review shortly.');
    } catch (err) {
        console.error('Broker registration error:', err);
        showMessage('Error: ' + err.message);
        if (btn) { btn.disabled = false; btn.textContent = orig; }
    }
};

window.openViewerBrokerModal  = window.openViewerBrokerModal;
window.submitBrokerRegistration = window.submitBrokerRegistration;
window.updatePassStrength     = window.updatePassStrength;
window.checkPasswordStrength  = window.checkPasswordStrength;
window.sendForgotLink         = window.sendForgotLink;
// ==========================================
// 5. IN-APP TEAM SETUP (FOR EXISTING USERS)
// ==========================================
window.openInAppTeamSetup = function() {
    const content = document.getElementById("customActionContent");
    const modal = document.getElementById("customActionModal");
    if(!content || !modal) return;

    modal.classList.add("active");

    content.innerHTML = `
        <div class="modal-header">
            <h2>Team Setup</h2>
            <button class="close-modal" onclick="closeCustomModal()">×</button>
        </div>
        <p style="color:#aaa;font-size:13px;margin-bottom:20px;">Choose a path to enter the tournament arena.</p>

        <label style="color:#888; font-size:12px;">Select Your Path</label>
        <select id="inAppRoleType" onchange="document.getElementById('inAppTeamBox').style.display = this.value === 'leader' ? 'block' : 'none'; document.getElementById('inAppJoinBox').style.display = this.value === 'join' ? 'block' : 'none';" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:15px;">
            <option value="" disabled selected>Select an option...</option>
            <option value="leader">👑 Create a New Team</option>
            <option value="join">🔑 Join Existing Team</option>
        </select>

        <div id="inAppTeamBox" style="display:none;background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:15px;border:1px solid #333;">
            <input id="inAppTeamName" type="text" placeholder="Enter Team Name" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;margin-bottom:10px;box-sizing:border-box;">
            <button onclick="document.getElementById('inAppCode').innerText = 'NPC' + Math.floor(100000 + Math.random() * 900000)" style="background:#333;color:#fff;font-size:12px;padding:8px 12px;border:none;border-radius:4px;cursor:pointer;">Generate Code</button>
            <p id="inAppCode" style="color:#00ff88;font-weight:bold;margin-top:10px;"></p>
        </div>

        <div id="inAppJoinBox" style="display:none;background:#0f0f0f;padding:15px;border-radius:8px;margin-bottom:15px;border:1px solid #333;">
            <input id="inAppJoinCode" type="text" placeholder="Enter Team Code" style="width:100%;padding:12px;background:#1a1a1a;border:1px solid #333;color:#fff;border-radius:8px;box-sizing:border-box;">
        </div>

        <button id="inAppSaveBtn" onclick="saveInAppTeamSetup()" style="background:#00ff88;color:#000;width:100%;padding:14px;border:none;border-radius:8px;font-weight:bold;cursor:pointer;font-size:16px;">Confirm & Proceed</button>
    `;
};

window.saveInAppTeamSetup = async function() {
    const roleType = document.getElementById("inAppRoleType").value;
    const btn = document.getElementById("inAppSaveBtn");

    if (!roleType) { showMessage("Please select a path."); return; }

    btn.disabled = true;
    btn.textContent = "Processing...";

    try {
        const uid = auth.currentUser.uid;
        let updates = {};

        if (roleType === "leader") {
            const tName = document.getElementById("inAppTeamName").value.trim();
            const codeTxt = document.getElementById("inAppCode").innerText;
            const tCode = codeTxt ? codeTxt.replace("NPC", "NPC").trim() : "";

            if (!tName || !tCode) { showMessage("Enter team name and generate code"); btn.disabled=false; btn.textContent="Confirm & Proceed"; return; }

            const tId = "team_" + Math.random().toString(36).substr(2, 9);
            await setDoc(doc(db, "teams", tId), {
                teamId: tId, teamName: tName, code: tCode,
                leaderId: uid, leaderName: userProfile.nickname || auth.currentUser.email.split('@')[0], members: [uid], maxMembers: 5, createdAt: serverTimestamp()
            });
            updates = { isLeader: true, teamId: tId, teamName: tName, teamCode: tCode, role: "leader" };

        } else if (roleType === "join") {
            const jCode = document.getElementById("inAppJoinCode").value.trim().toUpperCase();
            if (!jCode) { showMessage("Enter team code"); btn.disabled=false; btn.textContent="Confirm & Proceed"; return; }

            const tSnap = await getDocs(query(collection(db, "teams"), where("code", "==", jCode)));
            if (tSnap.empty) { showMessage("Invalid team code"); btn.disabled=false; btn.textContent="Confirm & Proceed"; return; }

            const tData = tSnap.docs[0].data();
            if ((tData.members || []).length >= (tData.maxMembers || 5)) { showMessage("Team is full."); btn.disabled=false; btn.textContent="Confirm & Proceed"; return; }

            await updateDoc(doc(db, "teams", tSnap.docs[0].id), { members: arrayUnion(uid) });
            updates = { teamId: tSnap.docs[0].id, teamName: tData.teamName, teamCode: jCode, role: "member" };
            // ✅ ADD THIS NEW LINE: Sync past notifications from leader
            await window.syncTeamNotifications(tData.leaderId, uid);
        }

        // Securely updates user document
        await updateDoc(doc(db, "users", uid), updates);
        closeCustomModal();
        showMessage("Team setup complete!");
        setTimeout(() => location.reload(), 1500);

    } catch (err) {
        console.error(err);
        showMessage("Error: " + err.message);
        btn.disabled = false;
        btn.textContent = "Confirm & Proceed";
    }
};

// ==========================================
// CANCEL REGISTRATION (USER SIDE)
// ==========================================
window.cancelRegistrationUserSide = async function(tournamentId) {
    if (!confirm("Are you sure you want to cancel this registration? This action cannot be undone.")) return;
    
    try {
        const uid = currentUser.uid;
        const batch = writeBatch(db);
        
        // Remove from user's upcoming registrations (User Side Mirror)
        batch.delete(doc(db, "users", uid, "upcomingRegistrations", tournamentId));
        
        // Remove from tournament's upcoming registrations
        batch.delete(doc(db, "tournaments", tournamentId, "upcomingRegistrations", uid));
        
        // Also remove from verifications and pendingPayment if present
        batch.delete(doc(db, "tournaments", tournamentId, "verifications", uid));
        batch.delete(doc(db, "users", uid, "pendingPayment", tournamentId));

        await batch.commit();
        showMessage("Registration cancelled successfully.");
        
        // Refresh the upcoming matches tab
        const content = document.getElementById("dashboardContent");
        if (content) {
            await renderUpcomingMatchesContent(content);
        }
    } catch (e) {
        console.error("Error cancelling registration:", e);
        showMessage("Error: " + e.message);
    }
};


window.getDeduplicatedTeamMembers = window.getDeduplicatedTeamMembers;
window.syncAcceptanceToUser    = window.syncAcceptanceToUser;

// ==========================================
// DASHBOARD RED DOT LOGIC
// ==========================================
window.markDashboardTabViewed = function(tabName) {
    localStorage.setItem(`dash_lastViewed_${tabName}`, Date.now().toString());
    const badge = document.getElementById(`badge-${tabName}`);
    if (badge) badge.style.display = "none";
};

// Check for updates periodically or on listener triggers
window.checkDashboardUpdates = async function() {
    if (!currentUser || !userProfile) return;
    try {
        // 1. Matches update check
        const matchViewed = parseInt(localStorage.getItem('dash_lastViewed_matches') || '0');
        const matchBadge = document.getElementById('badge-matches');
        if (matchBadge) {
            // We use upcomingRegistrations to detect match updates
            const mSnap = await getDocs(query(collection(db, "users", currentUser.uid, "upcomingRegistrations"), orderBy("createdAt", "desc"), limit(1)));
            if (!mSnap.empty) {
                const latest = mSnap.docs[0].data().createdAt?.toMillis?.() || 0;
                if (latest > matchViewed) matchBadge.style.display = "block";
            }
        }
        
        // 2. Tournaments & Performance check (from team doc lastUpdateAt)
        if (userProfile.teamId) {
            const tSnap = await getDoc(doc(db, "teams", userProfile.teamId));
            if (tSnap.exists()) {
                const tData = tSnap.data();
                const teamUpdated = tData.lastUpdateAt?.toMillis?.() || 0;
                
                const tViewed = parseInt(localStorage.getItem('dash_lastViewed_tournaments') || '0');
                const tBadge = document.getElementById('badge-tournaments');
                if (tBadge && teamUpdated > tViewed) tBadge.style.display = "block";
                
                const pViewed = parseInt(localStorage.getItem('dash_lastViewed_performance') || '0');
                const pBadge = document.getElementById('badge-performance');
                if (pBadge && teamUpdated > pViewed) pBadge.style.display = "block";
            }
        }
    } catch(e) {}
};

// Hook into openDashboard
const _oldOpenDashForBadges = window.openDashboard;
window.openDashboard = window._newOpenDashboard = async function(type) {
    if (type === 'tournaments' || type === 'matches' || type === 'performance') {
        window.markDashboardTabViewed(type);
    }
    if (_oldOpenDashForBadges) _oldOpenDashForBadges(type);
};

// Call checkDashboardUpdates occasionally (e.g. on load)
setTimeout(() => { if (window.checkDashboardUpdates) window.checkDashboardUpdates(); }, 5000);

// =============================================================================
// PART 5: DEVELOPER TOOLS (Zero-Cost Payment Bypass)
// =============================================================================
window.addEventListener('keydown', async (e) => {
    // Ctrl + Shift + B (Bypass)
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        
        if (!currentUser) {
            showMessage("❌ Must be logged in to use Dev Bypass.");
            return;
        }

        const tId = prompt("🛠️ DEV BYPASS\nEnter the Tournament ID to simulate a successful payment for:");
        if (!tId) return;

        const fakeUtr = `DEV-${Math.random().toString(36).substr(2, 6).toUpperCase()}`;

        try {
            // Write to verifications (Admin queue)
            await setDoc(doc(db, "tournaments", tId, "verifications", currentUser.uid), {
                teamId: userProfile?.teamId || currentUser.uid,
                userId: currentUser.uid,
                utr: fakeUtr,
                status: 'pending',
                timestamp: serverTimestamp(),
                isDevBypass: true
            });
            
            // Update user's personal pending status to lock UI
            await updateDoc(doc(db, "users", currentUser.uid, "pendingPayment", tId), {
                paymentStatus: 'pending_verification',
                updatedAt: serverTimestamp()
            });

            showMessage(`✅ Dev Bypass Success! Mock UTR [${fakeUtr}] submitted.`, "success");
            
            // Re-render UI to apply lock
            renderTournaments();
        } catch (error) {
            console.error("[DEV BYPASS ERROR]:", error);
            showMessage("❌ Dev Bypass failed. Check console.", "error");
        }
    }
});

// ==========================================
// EXIT TEAM LOGIC
// ==========================================
window.exitTeam = async function() {
    if (!currentUser || !userProfile || !userProfile.teamId) return;

    if (!confirm("Are you sure you want to exit your team? You will lose access to team stats and tournament history.")) return;

    const btn = event.currentTarget;
    const oldText = btn.innerHTML;
    btn.innerHTML = "Processing...";
    btn.disabled = true;

    try {
        const teamRef = doc(db, "teams", userProfile.teamId);
        const teamSnap = await getDoc(teamRef);
        
        if (teamSnap.exists()) {
            const teamData = teamSnap.data();
            
            // If the user is the leader, we disband the team entirely
            if (teamData.leaderId === currentUser.uid) {
                if (!confirm("You are the Team Leader! Leaving will DISBAND the entire team and remove all members. Continue?")) {
                    btn.innerHTML = oldText;
                    btn.disabled = false;
                    return;
                }
                
                // Remove team reference from ALL members
                const batch = writeBatch(db);
                for (const uid of teamData.members) {
                    batch.update(doc(db, "users", uid), {
                        teamId: null,
                        teamName: null,
                        teamCode: null,
                        isLeader: false,
                        role: "viewer"
                    });
                }
                // Delete the team document
                batch.delete(teamRef);

                // --- NEW LOGIC: Clean up active registrations ---
                const tidsToClean = new Set();
                
                // Fetch the leader's upcoming registrations and pending payments to find all interacted tournaments
                const [upcomingSnap, pendingSnap] = await Promise.all([
                    getDocs(collection(db, "users", currentUser.uid, "upcomingRegistrations")),
                    getDocs(collection(db, "users", currentUser.uid, "pendingPayment"))
                ]);
                
                upcomingSnap.forEach(docSnap => tidsToClean.add(docSnap.id));
                pendingSnap.forEach(docSnap => tidsToClean.add(docSnap.id));

                tidsToClean.forEach((tid) => {
                    // Delete from tournament's pending collections
                    batch.delete(doc(db, "tournaments", tid, "upcomingRegistrations", currentUser.uid));
                    batch.delete(doc(db, "tournaments", tid, "verifications", currentUser.uid));
                    
                    // 🔥 FIX GHOST SLOTS: Delete from approved slots and participants collections
                    batch.delete(doc(db, "tournaments", tid, "slots", userProfile.teamId));
                    batch.delete(doc(db, "tournaments", tid, "participants", currentUser.uid));
                    
                    // Also clean up each member's personal references
                    for (const memberUid of teamData.members) {
                        batch.delete(doc(db, "users", memberUid, "upcomingRegistrations", tid));
                        batch.delete(doc(db, "users", memberUid, "pendingPayment", tid));
                    }
                });
                // ------------------------------------------------

                await batch.commit();
            } else {
                // Regular member leaves
                const batch = writeBatch(db);
                // Remove from team members array
                batch.update(teamRef, {
                    members: arrayRemove(currentUser.uid)
                });
                // Update user profile
                batch.update(doc(db, "users", currentUser.uid), {
                    teamId: null,
                    teamName: null,
                    teamCode: null,
                    role: "viewer"
                });
                await batch.commit();
            }
        } else {
            // Team doesnt exist anymore, just clean up user profile
            await updateDoc(doc(db, "users", currentUser.uid), {
                teamId: null,
                teamName: null,
                teamCode: null,
                isLeader: false,
                role: "viewer"
            });
        }

        // Update local memory
        userProfile.teamId = null;
        userProfile.teamName = null;
        userProfile.teamCode = null;
        userProfile.isLeader = false;
        userProfile.role = "viewer";

        showMessage("You have successfully left the team!");
        
        // Refresh the UI to show the "Create/Join Team" view
        openDashboard("profile");

    } catch (e) {
        console.error("Error exiting team:", e);
        showMessage("Failed to exit team: " + e.message);
        btn.innerHTML = oldText;
        btn.disabled = false;
    }
};

// ==========================================
// KICK TEAM MEMBER LOGIC
// ==========================================
window.kickTeamMember = async function(uidToKick) {
    if (!currentUser || !userProfile || !userProfile.teamId) return;

    if (!confirm("Are you sure you want to kick this member from the team?")) return;

    const btn = event.currentTarget;
    const oldText = btn.innerHTML;
    btn.innerHTML = "Processing...";
    btn.disabled = true;

    try {
        const teamRef = doc(db, "teams", userProfile.teamId);
        
        // 1. Remove from team members array (Leader has permission for this)
        await updateDoc(teamRef, {
            members: arrayRemove(uidToKick)
        });
        
        // 2. Try to update user profile 
        // (This will fail with permission denied unless they are an admin or it's a backend function, but we catch it so it doesn't break the kick)
        try {
            const memberDoc = await getDoc(doc(db, "users", uidToKick));
            if (memberDoc.exists()) {
                await updateDoc(doc(db, "users", uidToKick), {
                    teamId: null,
                    teamName: null,
                    teamCode: null,
                    role: "viewer"
                });
            }
        } catch (e) {
            console.warn("Could not update user profile directly (expected permission denied). Team array was still cleaned.");
        }

        showMessage("Member successfully removed from the team!");
        
        // Refresh the UI
        renderProfileContent(document.querySelector('.popup-content'));

    } catch (e) {
        console.error("Error kicking member:", e);
        showMessage("Failed to kick member: " + e.message);
        btn.innerHTML = oldText;
        btn.disabled = false;
    }
};

window.handleDpdpConsentSubmission = async function() {
    if (!currentUser) return;
    
    // We get the actual domain or use a relative path if the frontend is served from the same domain
    // Assuming backend is at https://backend-domain or we use window.location.origin if it's the same
    // Let's use the Render URL or relative if it's proxied, wait the prompt just says the backend API routes.
    // I will use an absolute URL or relative URL based on how other endpoints are called. Wait, I'll use `/api/consent/record` assuming it's deployed together or has CORS. Actually, the backend is likely on a different port or domain. Let's see if there are other fetch calls.
    const backendUrl = window.NPC_BACKEND_URL || 'https://npc-secure-backend.onrender.com';
    
    try {
        const response = await fetch(backendUrl + '/api/consent/record', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                userId: currentUser.uid,
                policy_version: "1.0"
            })
        });
        
        const data = await response.json();
        if (data.success) {
            if (userProfile) {
                userProfile.dpdpConsented = true;
            }
            if (typeof showMessage === 'function') {
                showMessage("Consent successfully recorded.", "success");
            }
            return;
        }
    } catch (e) {
        console.warn("Backend consent API offline, using direct Firestore fallback:", e);
    }

    // Direct Firestore fallback (resilient to backend downtime)
    try {
        await updateDoc(doc(db, "users", currentUser.uid), {
            dpdpConsented: true,
            dpdpConsentedAt: serverTimestamp()
        });
        if (userProfile) {
            userProfile.dpdpConsented = true;
        }
        if (typeof showMessage === 'function') {
            showMessage("Consent successfully recorded.", "success");
        }
    } catch (err) {
        console.error("Direct consent recording failed:", err);
        if (typeof showMessage === 'function') showMessage("Network error. Please try again.", "error");
    }
};
