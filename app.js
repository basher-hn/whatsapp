import {
  auth,
  db,
  authApi,
  dbApi,
  DEFAULT_AVATAR,
  getCountryFlag,
  detectAutoCountry,
  uploadToImgBB,
  escapeHtml,
  formatClock,
  getChatId
} from "./config.js";

let currentUser = null;
let myProfile = null;
let allUsersMap = {};
let onlineMap = {};
let allStatusesList = [];
let viewedProfileUid = null;

let activePeerUid = null;
let activeChatRef = null;

/* Notifications */
let unreadBySender = {};
let missedCallsList = [];
let seenNotifIds = new Set();
let toastTimer = null;

/* WebRTC */
let localStream = null;
let remoteMediaStream = null;
let peerConn = null;
let activeCallPath = null;
let activeCallTargetUid = null;
let activeCallWasAnswered = false;
let activeCallIsVideo = false;
let pendingIncomingCall = null;
let iceQueue = [];
let activeCallAnswerRef = null;
let activePeerCandRef = null;

/* ===== صوت تنبيه خفيف ===== */
function playNotifySound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.25);
  } catch (e) {}
}

function showToast(title, text, isMissed, onClickFn) {
  const el = document.getElementById("waToast");
  const icon = document.getElementById("waToastIcon");
  document.getElementById("waToastTitle").innerText = title;
  document.getElementById("waToastText").innerText = text;
  el.classList.toggle("missed", !!isMissed);
  icon.className = isMissed ? "fa-solid fa-phone-missed" : "fa-solid fa-comment-dots";
  el.classList.remove("hidden");
  el.onclick = () => {
    el.classList.add("hidden");
    if (onClickFn) onClickFn();
  };
  playNotifySound();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 4500);
}

/* ===== التنقل بين التبويبات ===== */
function switchTab(tabName) {
  document.querySelectorAll(".wa-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  ["chats", "status", "calls", "profile"].forEach((t) => {
    document.getElementById(`tab-${t}`).classList.toggle("hidden", t !== tabName);
  });
  if (tabName === "calls") {
    markMissedCallsRead();
  }
}

document.querySelectorAll(".wa-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.tab === "profile" && currentUser) {
      openUserProfile(currentUser.uid);
    } else {
      switchTab(btn.dataset.tab);
    }
  });
});

document.getElementById("quickProfileBtn").onclick = () => {
  if (currentUser) openUserProfile(currentUser.uid);
};
document.getElementById("backToMyProfBtn").onclick = () => {
  if (currentUser) openUserProfile(currentUser.uid);
};
document.getElementById("logoutBtn").onclick = async () => {
  if (currentUser) await dbApi.remove(dbApi.ref(db, `online/${currentUser.uid}`));
  await authApi.signOut(auth);
  window.location.replace("login.html");
};

/* ===== فحص تسجيل الدخول ===== */
authApi.onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.replace("login.html");
    return;
  }
  currentUser = user;
  viewedProfileUid = user.uid;

  try {
    const userRef = dbApi.ref(db, `users/${user.uid}`);
    const snap = await dbApi.get(userRef);
    if (!snap.exists()) {
      const city = await detectAutoCountry();
      await dbApi.set(userRef, {
        uid: user.uid,
        name: user.displayName || "مشترك جديد",
        email: user.email || "",
        avatar: user.photoURL || DEFAULT_AVATAR,
        bio: "أهلاً بكم في واتساب صدفة حلوة",
        city,
        createdAt: Date.now()
      });
    }

    const myOnlineRef = dbApi.ref(db, `online/${user.uid}`);
    await dbApi.set(myOnlineRef, true);
    dbApi.onDisconnect(myOnlineRef).remove();

    listenToUsersAndOnline();
    listenToStatuses();
    listenToIncomingCalls();
    listenToNotifications();
  } catch (err) {
    document.getElementById("usersListContainer").innerHTML =
      `<div class="wa-info-banner" style="color:#c0392b;">خطأ في الاتصال: ${err.message}</div>`;
  }
});

/* ===== التنبيهات (الرسائل + المكالمات الفائتة) ===== */
async function sendNotification(targetUid, payload) {
  if (!targetUid || targetUid === currentUser.uid) return;
  try {
    await dbApi.push(dbApi.ref(db, `notifications/${targetUid}`), {
      ...payload,
      fromUid: currentUser.uid,
      fromName: (myProfile && myProfile.name) || "مشترك",
      timestamp: Date.now(),
      read: false
    });
  } catch (e) {}
}

function listenToNotifications() {
  dbApi.onValue(dbApi.ref(db, `notifications/${currentUser.uid}`), (snap) => {
    unreadBySender = {};
    missedCallsList = [];
    let totalUnreadMsgs = 0;
    let totalUnreadMissed = 0;

    if (snap.exists()) {
      snap.forEach((child) => {
        const id = child.key;
        const n = child.val();
        if (!n) return;

        const isNew = !seenNotifIds.has(id);
        seenNotifIds.add(id);

        if (n.type === "message" && !n.read) {
          if (activePeerUid === n.fromUid) {
            dbApi.update(dbApi.ref(db, `notifications/${currentUser.uid}/${id}`), { read: true });
          } else {
            unreadBySender[n.fromUid] = (unreadBySender[n.fromUid] || 0) + 1;
            totalUnreadMsgs++;
            if (isNew && Date.now() - (n.timestamp || 0) < 15000) {
              showToast(`لديك رسالة جديدة من ${n.fromName}`, n.text || "📷 صورة", false, () => {
                switchTab("chats");
                openChatRoom(n.fromUid);
              });
            }
          }
        } else if (n.type === "missed_call") {
          missedCallsList.push({ id, ...n });
          if (!n.read) {
            totalUnreadMissed++;
            if (isNew && Date.now() - (n.timestamp || 0) < 15000) {
              showToast(
                `لديك مكالمة ${n.video ? "فيديو " : ""}فائتة`,
                `من ${n.fromName}`,
                true,
                () => switchTab("calls")
              );
            }
          }
        }
      });
    }

    const chatsBadge = document.getElementById("chatsBadge");
    chatsBadge.innerText = totalUnreadMsgs;
    chatsBadge.classList.toggle("hidden", totalUnreadMsgs === 0);

    const callsBadge = document.getElementById("callsBadge");
    callsBadge.innerText = totalUnreadMissed;
    callsBadge.classList.toggle("hidden", totalUnreadMissed === 0);

    renderUsersList();
    renderMissedCalls();
  });
}

async function markSenderMsgsRead(senderUid) {
  const snap = await dbApi.get(dbApi.ref(db, `notifications/${currentUser.uid}`));
  if (!snap.exists()) return;
  snap.forEach((child) => {
    const n = child.val();
    if (n && n.type === "message" && n.fromUid === senderUid && !n.read) {
      dbApi.update(dbApi.ref(db, `notifications/${currentUser.uid}/${child.key}`), { read: true });
    }
  });
}

async function markMissedCallsRead() {
  if (!currentUser) return;
  const snap = await dbApi.get(dbApi.ref(db, `notifications/${currentUser.uid}`));
  if (!snap.exists()) return;
  snap.forEach((child) => {
    const n = child.val();
    if (n && n.type === "missed_call" && !n.read) {
      dbApi.update(dbApi.ref(db, `notifications/${currentUser.uid}/${child.key}`), { read: true });
    }
  });
}

function renderMissedCalls() {
  const box = document.getElementById("missedCallsList");
  if (!missedCallsList.length) {
    box.innerHTML = `<div class="wa-info-banner" style="margin:0;">لا توجد مكالمات فائتة</div>`;
    return;
  }
  const sorted = [...missedCallsList].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  box.innerHTML = sorted.map((m) => `
    <div class="wa-missed-card">
      <div>
        <div style="font-weight:800; font-size:13.5px; color:#991b1b;">
          <i class="fa-solid ${m.video ? "fa-video" : "fa-phone-missed"}"></i>
          مكالمة ${m.video ? "فيديو " : ""}فائتة من ${escapeHtml(m.fromName)}
        </div>
        <div style="font-size:11px; color:#667781; margin-top:2px;">${formatClock(m.timestamp)}</div>
      </div>
      <button type="button" class="wa-btn green" style="padding:6px 10px; font-size:12px;" data-callback="${m.fromUid}" data-vid="${m.video ? "1" : "0"}">
        <i class="fa-solid fa-phone"></i> معاودة
      </button>
    </div>
  `).join("");

  box.querySelectorAll("[data-callback]").forEach((btn) => {
    btn.onclick = () => {
      activePeerUid = btn.dataset.callback;
      startCall(btn.dataset.vid === "1");
    };
  });
}

/* ===== البروفايل ===== */
function openUserProfile(uid) {
  viewedProfileUid = uid;
  switchTab("profile");
  renderViewedProfile();
}

function renderViewedProfile() {
  if (!currentUser || !viewedProfileUid) return;
  const isMe = viewedProfileUid === currentUser.uid;
  const u = allUsersMap[viewedProfileUid] || (isMe ? myProfile : null) || {};
  const isOnline = isMe || !!onlineMap[viewedProfileUid];
  const city = u.city || "العراق";

  document.getElementById("profAvatarImg").src = u.avatar || DEFAULT_AVATAR;
  document.getElementById("profAvatarImg").onclick = () => {
    if (u.avatar) window.open(u.avatar, "_blank");
  };
  document.getElementById("profNameDisplay").innerText = u.name || "مشترك";
  document.getElementById("profCountryBadge").innerText = `${city} ${getCountryFlag(city)}`;
  document.getElementById("profOnlineBadge").innerHTML = isOnline
    ? `<i class="fa-solid fa-circle" style="color:#25d366; font-size:8px;"></i> متصل الآن`
    : `<i class="fa-solid fa-circle" style="color:#94a3b8; font-size:8px;"></i> غير متصل`;
  document.getElementById("profBioDisplay").innerText = u.bio || "أهلاً بكم في واتساب صدفة حلوة";

  document.getElementById("changeAvatarBtn").classList.toggle("hidden", !isMe);
  document.getElementById("myProfileEditCard").classList.toggle("hidden", !isMe);
  document.getElementById("otherUserActions").classList.toggle("hidden", isMe);
  document.getElementById("backToMyProfBtn").classList.toggle("hidden", isMe);

  if (!isMe) {
    document.getElementById("profChatBtn").onclick = () => {
      switchTab("chats");
      openChatRoom(viewedProfileUid);
    };
    document.getElementById("profVoiceBtn").onclick = () => {
      activePeerUid = viewedProfileUid;
      startCall(false);
    };
    document.getElementById("profVideoBtn").onclick = () => {
      activePeerUid = viewedProfileUid;
      startCall(true);
    };
  }

  const userStatuses = allStatusesList.filter((s) => s.uid === viewedProfileUid);
  const box = document.getElementById("profUserStatuses");
  if (!userStatuses.length) {
    box.innerHTML = `<div style="font-size:13px; color:#667781; text-align:center;">لا توجد حالات منشورة حالياً</div>`;
  } else {
    box.innerHTML = userStatuses.map((s) => `
      <div class="wa-status-card" style="padding:10px;">
        <div style="font-size:11px; color:#667781; margin-bottom:4px;">${formatClock(s.timestamp)}</div>
        ${s.text ? `<div class="wa-status-text">${escapeHtml(s.text)}</div>` : ""}
        ${s.imageUrl ? `<img src="${escapeHtml(s.imageUrl)}" class="wa-status-img" onclick="window.open('${escapeHtml(s.imageUrl)}','_blank')">` : ""}
      </div>
    `).join("");
  }
}

document.getElementById("changeAvatarBtn").onclick = () => document.getElementById("profAvatarFile").click();

document.getElementById("profAvatarFile").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const msgEl = document.getElementById("profMsg");
  msgEl.innerText = "جاري رفع الصورة الشخصية...";
  msgEl.classList.remove("hidden");
  try {
    const url = await uploadToImgBB(file);
    await dbApi.update(dbApi.ref(db, `users/${currentUser.uid}`), { avatar: url });
    msgEl.innerText = "تم تحديث الصورة الشخصية بنجاح!";
  } catch (err) {
    msgEl.innerText = "فشل الرفع: " + err.message;
  } finally {
    e.target.value = "";
  }
};

document.getElementById("saveProfBtn").onclick = async () => {
  const name = document.getElementById("profNameInput").value.trim();
  const bio = document.getElementById("profBioInput").value.trim();
  const updates = {};
  if (name) updates.name = name;
  if (bio) updates.bio = bio;
  if (!Object.keys(updates).length) return;

  await dbApi.update(dbApi.ref(db, `users/${currentUser.uid}`), updates);
  document.getElementById("profNameInput").value = "";
  document.getElementById("profBioInput").value = "";
  const msgEl = document.getElementById("profMsg");
  msgEl.innerText = "تم حفظ التعديلات بنجاح!";
  msgEl.classList.remove("hidden");
};

/* ===== قائمة المشتركين والدردشة ===== */
function listenToUsersAndOnline() {
  dbApi.onValue(dbApi.ref(db, "users"), async (snap) => {
    allUsersMap = snap.val() || {};
    myProfile = allUsersMap[currentUser.uid] || myProfile;
    if (myProfile && !myProfile.city) {
      const city = await detectAutoCountry();
      await dbApi.update(dbApi.ref(db, `users/${currentUser.uid}`), { city });
    }
    renderUsersList();
    renderViewedProfile();
  });

  dbApi.onValue(dbApi.ref(db, "online"), (snap) => {
    onlineMap = snap.val() || {};
    renderUsersList();
    if (activePeerUid) updatePeerHeader();
    renderViewedProfile();
  });
}

function renderUsersList() {
  const box = document.getElementById("usersListContainer");
  const uids = Object.keys(allUsersMap).filter((u) => u !== currentUser.uid);
  if (!uids.length) {
    box.innerHTML = `<div class="wa-info-banner">لا يوجد مشتركون آخرون بعد. شارك الرابط مع أصدقائك لتبدأ الدردشة!</div>`;
    return;
  }

  box.innerHTML = uids.map((uid) => {
    const u = allUsersMap[uid];
    const isOnline = !!onlineMap[uid];
    const unread = unreadBySender[uid] || 0;
    return `
      <div class="wa-chat-item">
        <div class="wa-avatar-wrap" data-prof="${uid}" title="عرض البروفايل">
          <img src="${escapeHtml(u.avatar || DEFAULT_AVATAR)}" onerror="this.src='${DEFAULT_AVATAR}'" class="wa-avatar">
          ${isOnline ? '<span class="wa-online-dot"></span>' : ""}
        </div>
        <div class="wa-chat-body" data-chat="${uid}">
          <div class="wa-chat-top">
            <span class="wa-chat-name">${escapeHtml(u.name || "مشترك")}</span>
            <div>
              ${unread > 0 ? `<span class="wa-badge-count">${unread}</span>` : ""}
              <span class="wa-chat-status-lbl ${isOnline ? "online" : ""}">${isOnline ? "متصل الآن" : "غير متصل"}</span>
            </div>
          </div>
          <div class="wa-chat-preview">${escapeHtml(u.bio || "اضغط لبدء المحادثة")}</div>
        </div>
      </div>
    `;
  }).join("");

  box.querySelectorAll("[data-prof]").forEach((el) => {
    el.onclick = () => openUserProfile(el.dataset.prof);
  });
  box.querySelectorAll("[data-chat]").forEach((el) => {
    el.onclick = () => openChatRoom(el.dataset.chat);
  });
}

function updatePeerHeader() {
  const isOnline = !!onlineMap[activePeerUid];
  document.getElementById("peerStatus").innerText = isOnline ? "متصل الآن" : "غير متصل";
  document.getElementById("peerDot").classList.toggle("hidden", !isOnline);
}

function openChatRoom(peerUid) {
  activePeerUid = peerUid;
  markSenderMsgsRead(peerUid);

  const peer = allUsersMap[peerUid] || {};
  document.getElementById("peerName").innerText = peer.name || "مشترك";
  document.getElementById("peerAvatar").src = peer.avatar || DEFAULT_AVATAR;
  updatePeerHeader();

  document.getElementById("peerProfileTrigger").onclick = () => openUserProfile(peerUid);
  document.getElementById("peerInfoTrigger").onclick = () => openUserProfile(peerUid);

  document.getElementById("chatsListView").classList.add("hidden");
  document.getElementById("chatRoomView").classList.remove("hidden");

  if (activeChatRef) dbApi.off(activeChatRef);
  const chatId = getChatId(currentUser.uid, peerUid);
  activeChatRef = dbApi.ref(db, `chats/${chatId}/messages`);

  dbApi.onValue(activeChatRef, (snap) => {
    const stage = document.getElementById("messagesStage");
    const msgs = [];
    if (snap.exists()) {
      snap.forEach((child) => {
        const v = child.val();
        msgs.push({ id: child.key, ...v });
        if (v.senderUid !== currentUser.uid && !v.read) {
          dbApi.update(dbApi.ref(db, `chats/${chatId}/messages/${child.key}`), { read: true });
        }
      });
    }
    if (!msgs.length) {
      stage.innerHTML = `<div class="wa-info-banner">ابدأ المحادثة الآن بإرسال أول رسالة 👋</div>`;
      return;
    }
    stage.innerHTML = msgs.map((m) => {
      const mine = m.senderUid === currentUser.uid;
      return `
        <div class="wa-msg ${mine ? "out" : "in"}">
          ${m.imageUrl ? `<img src="${escapeHtml(m.imageUrl)}" class="wa-msg-img" onclick="window.open('${escapeHtml(m.imageUrl)}','_blank')">` : ""}
          ${m.text ? `<div>${escapeHtml(m.text)}</div>` : ""}
          <div class="wa-msg-meta">
            <span>${formatClock(m.timestamp)}</span>
            ${mine ? `<span class="wa-ticks ${m.read ? "read" : ""}">✓✓</span>` : ""}
          </div>
        </div>
      `;
    }).join("");
    stage.scrollTop = stage.scrollHeight;
  });
}

document.getElementById("backToListBtn").onclick = () => {
  if (activeChatRef) dbApi.off(activeChatRef);
  activePeerUid = null;
  document.getElementById("chatRoomView").classList.add("hidden");
  document.getElementById("chatsListView").classList.remove("hidden");
};

async function sendTextMessage() {
  if (!activePeerUid) return;
  const inp = document.getElementById("msgInput");
  const text = inp.value.trim();
  if (!text) return;
  inp.value = "";
  const chatId = getChatId(currentUser.uid, activePeerUid);
  await dbApi.push(dbApi.ref(db, `chats/${chatId}/messages`), {
    senderUid: currentUser.uid,
    text,
    timestamp: Date.now(),
    read: false
  });
  await sendNotification(activePeerUid, { type: "message", text });
}

document.getElementById("sendMsgBtn").onclick = sendTextMessage;
document.getElementById("msgInput").onkeydown = (e) => {
  if (e.key === "Enter") sendTextMessage();
};

document.getElementById("attachImgBtn").onclick = () => document.getElementById("chatImageInput").click();
document.getElementById("chatImageInput").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file || !activePeerUid) return;
  try {
    const url = await uploadToImgBB(file);
    const chatId = getChatId(currentUser.uid, activePeerUid);
    await dbApi.push(dbApi.ref(db, `chats/${chatId}/messages`), {
      senderUid: currentUser.uid,
      imageUrl: url,
      timestamp: Date.now(),
      read: false
    });
    await sendNotification(activePeerUid, { type: "message", text: "📷 أرسل لك صورة" });
  } catch (err) {
    alert("فشل إرسال الصورة: " + err.message);
  } finally {
    e.target.value = "";
  }
};

/* ===== الحالات ===== */
document.getElementById("pickStatusImgBtn").onclick = () => document.getElementById("statusImgInput").click();
document.getElementById("statusImgInput").onchange = (e) => {
  const f = e.target.files[0];
  const lbl = document.getElementById("statusPickedLbl");
  if (f) {
    lbl.innerText = "تم اختيار صورة: " + f.name;
    lbl.classList.remove("hidden");
  } else {
    lbl.classList.add("hidden");
  }
};

document.getElementById("postStatusBtn").onclick = async () => {
  const inp = document.getElementById("statusInput");
  const fileInput = document.getElementById("statusImgInput");
  const text = inp.value.trim();
  const file = fileInput.files[0];
  if (!text && !file) return;

  const btn = document.getElementById("postStatusBtn");
  btn.disabled = true;
  try {
    let imageUrl = "";
    if (file) imageUrl = await uploadToImgBB(file);
    await dbApi.push(dbApi.ref(db, "statuses"), {
      uid: currentUser.uid,
      name: (myProfile && myProfile.name) || "مشترك",
      avatar: (myProfile && myProfile.avatar) || DEFAULT_AVATAR,
      text,
      imageUrl,
      timestamp: Date.now()
    });
    inp.value = "";
    fileInput.value = "";
    document.getElementById("statusPickedLbl").classList.add("hidden");
  } catch (e) {
    alert("تعذر نشر الحالة: " + e.message);
  } finally {
    btn.disabled = false;
  }
};

function listenToStatuses() {
  dbApi.onValue(dbApi.ref(db, "statuses"), (snap) => {
    const box = document.getElementById("statusesList");
    allStatusesList = [];
    if (snap.exists()) snap.forEach((c) => allStatusesList.push({ id: c.key, ...c.val() }));
    allStatusesList.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    renderViewedProfile();

    if (!allStatusesList.length) {
      box.innerHTML = `<div class="wa-info-banner">لا توجد حالات منشورة حالياً</div>`;
      return;
    }

    box.innerHTML = allStatusesList.map((s) => `
      <div class="wa-status-card">
        <div class="wa-status-head">
          <div class="wa-status-user-click" data-status-prof="${s.uid}">
            <div class="wa-avatar-wrap wa-status-ring" style="width: 44px; height: 44px;">
              <img src="${escapeHtml(s.avatar || DEFAULT_AVATAR)}" onerror="this.src='${DEFAULT_AVATAR}'" class="wa-avatar">
            </div>
            <div>
              <div style="font-weight: 700; font-size: 14px;">${escapeHtml(s.name)}</div>
              <div style="font-size: 11px; color: #667781;">${formatClock(s.timestamp)}</div>
            </div>
          </div>
          ${s.uid !== currentUser.uid ? `
            <button type="button" class="wa-btn soft" style="padding: 6px 10px; font-size: 12px;" data-status-chat="${s.uid}">
              <i class="fa-solid fa-comment-dots"></i> مراسلة
            </button>
          ` : ""}
        </div>
        ${s.text ? `<div class="wa-status-text">${escapeHtml(s.text)}</div>` : ""}
        ${s.imageUrl ? `<img src="${escapeHtml(s.imageUrl)}" class="wa-status-img" onclick="window.open('${escapeHtml(s.imageUrl)}','_blank')">` : ""}
      </div>
    `).join("");

    box.querySelectorAll("[data-status-prof]").forEach((el) => {
      el.onclick = () => openUserProfile(el.dataset.statusProf);
    });
    box.querySelectorAll("[data-status-chat]").forEach((el) => {
      el.onclick = () => {
        switchTab("chats");
        openChatRoom(el.dataset.statusChat);
      };
    });
  });
}

/* ===== المكالمات المباشرة (إصلاح الفيديو والصوت + المكالمات الفائتة) ===== */
async function flushIceQueue() {
  if (!peerConn || !peerConn.remoteDescription) return;
  while (iceQueue.length) {
    const c = iceQueue.shift();
    try {
      await peerConn.addIceCandidate(new RTCIceCandidate(c));
    } catch (e) {}
  }
}

function setupPeerConnection(callPath, isCaller) {
  iceQueue = [];
  remoteMediaStream = new MediaStream();

  const remoteVid = document.getElementById("remoteVideo");
  const remoteAud = document.getElementById("remoteAudio");
  remoteVid.srcObject = remoteMediaStream;
  remoteAud.srcObject = remoteMediaStream;

  peerConn = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" }
    ]
  });

  localStream.getTracks().forEach((tr) => peerConn.addTrack(tr, localStream));

  peerConn.ontrack = (ev) => {
    if (ev.track) {
      remoteMediaStream.addTrack(ev.track);
    }
    remoteVid.play().catch(() => {});
    remoteAud.play().catch(() => {});
  };

  const myNode = isCaller ? "callerCandidates" : "calleeCandidates";
  const peerNode = isCaller ? "calleeCandidates" : "callerCandidates";

  peerConn.onicecandidate = (ev) => {
    if (ev.candidate) dbApi.push(dbApi.ref(db, `${callPath}/${myNode}`), ev.candidate.toJSON());
  };

  activePeerCandRef = dbApi.ref(db, `${callPath}/${peerNode}`);
  dbApi.onChildAdded(activePeerCandRef, async (snap) => {
    const c = snap.val();
    if (!c || !peerConn) return;
    if (peerConn.remoteDescription) {
      try {
        await peerConn.addIceCandidate(new RTCIceCandidate(c));
      } catch (e) {}
    } else {
      iceQueue.push(c);
    }
  });
}

async function startCall(withVideo) {
  if (!activePeerUid) return;
  switchTab("calls");
  const statusEl = document.getElementById("callStatusText");
  try {
    await endCall(true);
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: withVideo ? { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
    const localVid = document.getElementById("localVideo");
    localVid.srcObject = localStream;
    localVid.play().catch(() => {});

    activeCallTargetUid = activePeerUid;
    activeCallWasAnswered = false;
    activeCallIsVideo = !!withVideo;
    activeCallPath = `calls/${activePeerUid}`;
    setupPeerConnection(activeCallPath, true);

    const offer = await peerConn.createOffer({
      offerToReceiveAudio: true,
      offerToReceiveVideo: !!withVideo
    });
    await peerConn.setLocalDescription(offer);

    await dbApi.set(dbApi.ref(db, activeCallPath), {
      callerUid: currentUser.uid,
      callerName: (myProfile && myProfile.name) || "مشترك",
      video: !!withVideo,
      status: "ringing",
      offer: { type: offer.type, sdp: offer.sdp },
      timestamp: Date.now()
    });

    statusEl.innerText = withVideo ? "جاري اتصال الفيديو بانتظار الرد..." : "جاري الرنين بانتظار الرد...";

    activeCallAnswerRef = dbApi.ref(db, `${activeCallPath}/answer`);
    dbApi.onValue(activeCallAnswerRef, async (snap) => {
      const ans = snap.val();
      if (ans && peerConn && !peerConn.remoteDescription) {
        activeCallWasAnswered = true;
        await peerConn.setRemoteDescription(new RTCSessionDescription(ans));
        await flushIceQueue();
        statusEl.innerText = "تم الاتصال بنجاح ✓";
      }
    });
  } catch (e) {
    statusEl.innerText = "تعذر بدء الاتصال (تأكد من صلاحية الكاميرا والمايك): " + e.message;
  }
}

document.getElementById("voiceCallBtn").onclick = () => startCall(false);
document.getElementById("videoCallBtn").onclick = () => startCall(true);

function listenToIncomingCalls() {
  dbApi.onValue(dbApi.ref(db, `calls/${currentUser.uid}`), (snap) => {
    const data = snap.val();
    const modal = document.getElementById("incomingCallBox");
    if (data && data.status === "ringing" && data.callerUid !== currentUser.uid) {
      pendingIncomingCall = data;
      document.getElementById("incomingCallerName").innerText = data.callerName || "مشترك";
      document.getElementById("incomingCallType").innerText = data.video ? "مكالمة فيديو مباشرة" : "مكالمة صوتية مباشرة";
      modal.classList.remove("hidden");
      playNotifySound();
    } else {
      modal.classList.add("hidden");
    }
  });
}

document.getElementById("acceptCallBtn").onclick = async () => {
  if (!pendingIncomingCall) return;
  document.getElementById("incomingCallBox").classList.add("hidden");
  switchTab("calls");
  const statusEl = document.getElementById("callStatusText");
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: pendingIncomingCall.video ? { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } } : false
    });
    const localVid = document.getElementById("localVideo");
    localVid.srcObject = localStream;
    localVid.play().catch(() => {});

    activeCallTargetUid = null;
    activeCallWasAnswered = true;
    activeCallPath = `calls/${currentUser.uid}`;
    setupPeerConnection(activeCallPath, false);

    await peerConn.setRemoteDescription(new RTCSessionDescription(pendingIncomingCall.offer));
    await flushIceQueue();

    const answer = await peerConn.createAnswer();
    await peerConn.setLocalDescription(answer);

    await dbApi.update(dbApi.ref(db, activeCallPath), {
      status: "connected",
      answer: { type: answer.type, sdp: answer.sdp }
    });
    statusEl.innerText = "تم الاتصال بنجاح ✓";
  } catch (e) {
    statusEl.innerText = "فشل الرد (فعّل صلاحية الكاميرا والمايك من إعدادات كروم): " + e.message;
  }
};

document.getElementById("rejectCallBtn").onclick = async () => {
  document.getElementById("incomingCallBox").classList.add("hidden");
  pendingIncomingCall = null;
  await dbApi.remove(dbApi.ref(db, `calls/${currentUser.uid}`));
};

async function endCall(silent) {
  /* إذا أغلق المتصل الخط قبل أن يرد الطرف الثاني -> نسجل مكالمة فائتة */
  if (!silent && activeCallTargetUid && !activeCallWasAnswered) {
    await sendNotification(activeCallTargetUid, {
      type: "missed_call",
      video: activeCallIsVideo
    });
  }

  if (activeCallAnswerRef) {
    dbApi.off(activeCallAnswerRef);
    activeCallAnswerRef = null;
  }
  if (activePeerCandRef) {
    dbApi.off(activePeerCandRef);
    activePeerCandRef = null;
  }
  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  if (peerConn) {
    peerConn.close();
    peerConn = null;
  }
  if (activeCallPath) {
    await dbApi.remove(dbApi.ref(db, activeCallPath));
    activeCallPath = null;
  }
  activeCallTargetUid = null;
  activeCallWasAnswered = false;
  iceQueue = [];
  remoteMediaStream = null;
  document.getElementById("localVideo").srcObject = null;
  document.getElementById("remoteVideo").srcObject = null;
  document.getElementById("remoteAudio").srcObject = null;
  if (!silent) {
    document.getElementById("callStatusText").innerText = "تم إنهاء المكالمة";
  }
}

document.getElementById("endCallBtn").onclick = () => endCall(false);
