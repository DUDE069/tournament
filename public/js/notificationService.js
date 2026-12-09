// notificationService.js

let messaging = null;
let notificationPermissionGranted = false;

// 1. REQUEST BROWSER NOTIFICATION PERMISSION
export async function requestNotificationPermission() {
    if (!("Notification" in window)) {
        console.log("[NOTIF] Browser doesn't support notifications");
        return false;
    }

    if (Notification.permission === "granted") {
        notificationPermissionGranted = true;
        return true;
    }

    try {
        const permission = await Notification.requestPermission();
        if (permission === "granted") {
            notificationPermissionGranted = true;
            console.log("[NOTIF] ✅ Permission granted!");
            return true;
        }
        return false;
    } catch (error) {
        console.error("[NOTIF] Error requesting permission:", error);
        return false;
    }
}

// 2. INITIALIZE FCM
export async function initializeFCM(app) {
    if (!notificationPermissionGranted) {
        console.log("[FCM] Skipping - no browser permission");
        return null;
    }

    try {
        // Import messaging functions
        const { getMessaging, getToken, onMessage } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-messaging.js');
        
        // Pass the app instance to getMessaging
        messaging = getMessaging(app);

       // WITH THIS
        let swReg = null;
        if ('serviceWorker' in navigator) {
            await navigator.serviceWorker.register('/firebase-messaging-sw.js');
            swReg = await navigator.serviceWorker.ready;
            console.log("[FCM] Service worker ready");
        }

        // REPLACE WITH YOUR ACTUAL VAPID KEY
        const VAPID_KEY = "BOUPsaw7DyjJl2VZx4yci5iFrixgZkyhSslGZQkVYemYmyj4i1AOhECUf2SZAgpZsf12EfxZ76FOYz9VQkyBqeY"; 

        const tokenOptions = { vapidKey: VAPID_KEY };
        if (swReg) {
            tokenOptions.serviceWorkerRegistration = swReg;
        }
        
        const token = await getToken(messaging, tokenOptions);

        if (token) {
            console.log("[FCM] ✅ FCM Token generated");
            
            // Setup Foreground Listener immediately after getting token
            listenForForegroundMessages(messaging, onMessage);
            
            return token;
        }
    } catch (error) {
        console.warn("[FCM] Initialization failed:", error);
    }

    return null;
}

// 3. SAVE FCM TOKEN
async function saveFCMToken(token, db, auth) {
    if (!auth.currentUser) return;

    try {
        const { doc, setDoc } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js');
        await setDoc(doc(db, "users", auth.currentUser.uid), {
            fcmToken: token,
            fcmTokenUpdated: new Date().toISOString()
        }, { merge: true });
        console.log("[FCM] Token saved to user profile");
    } catch (error) {
        console.error("[FCM] Error saving token:", error);
    }
}

// 4. LISTEN FOR FOREGROUND MESSAGES
function listenForForegroundMessages(messaging, onMessage) {
    onMessage(messaging, (payload) => {
        console.log("[FCM] Foreground message received:", payload);

        const { title, body } = payload.notification || payload.data || {};

        if (Notification.permission === "granted") {
            new Notification(title || "NPC Esports", {
                body: body || "New notification",
                icon: "/logo.png"
            });
        }

        // Show your custom in-app popup (assuming showPopup is globally available from main.js)
        if (typeof window.showPopup === 'function' && body) {
            window.showPopup("success", body, "View", () => {
                document.getElementById('customPopup')?.remove();
            });
        }
    });
}

// 5. MAIN SETUP FUNCTION
export async function setupNotifications(appOrDb, dbOrAuth, maybeAuth) {
    if (typeof window !== 'undefined' && window.AndroidBridge) {
        console.log("[NOTIF] Running inside Android APK — skipping web FCM so native FCM token is preserved.");
        return { enabled: true, native: true };
    }

    let app, db, auth;
    if (maybeAuth) {
        app = appOrDb;
        db = dbOrAuth;
        auth = maybeAuth;
    } else {
        db = appOrDb;
        auth = dbOrAuth;
        app = auth?.app || null;
    }

    console.log("[NOTIF] Setting up notifications...");

    const granted = await requestNotificationPermission();
    if (!granted) {
        return { enabled: false, reason: "permission_denied" };
    }

    // Pass 'app' down to initialization
    const token = await initializeFCM(app);

    if (token) {
        await saveFCMToken(token, db, auth);
    }

    return { enabled: true, token: token };
}