import {
  auth,
  db,
  authApi,
  dbApi,
  DEFAULT_AVATAR,
  DEFAULT_COVER,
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
let activePeerUid = null;
let activeChatRef = null;

/* WebRTC */
let localStream = null;
let peerConn = null;
let activeCallPath = null;
let pendingIncomingCall = null;

/* ===== التنقل بين التبويبات ===== */
function switchTab(tabName) {
  document.querySelectorAll(".wa-tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  ["chats", "status", "calls", "profile"].forEach((t) => {
    document.getElementById(`tab-${t}`).classList.toggle("hidden", t !== tabName);
  });
}

document.querySelectorAll(".wa-tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

document.getElementById("quickProfileBtn").onclick = () => switchTab("profile");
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

  const userRef = dbApi.ref(db, `users/${user.uid}`);
  const snap = await dbApi.get(userRef);
  if (!snap.exists()) {
    const city = await detectAutoCountry();
    await dbApi.set(userRef, {
      uid: user.uid,
      name: user.displayName || "مشترك جديد",
      email: user.email || "",
      avatar: user.photoURL || DEFAULT_AVATAR,
      coverUrl: DEFAULT_COVER,
      bio: "أهلاً بكم في واتساب صدفة حلوة",
      city,
      createdAt: Date.now()
    });
  }

  const myOnlineRef = dbApi.ref(db, `online/${user.uid}`);
  await dbApi.set(myOnlineRef, true);
  dbApi.onDisconnect(myOnlineRef).remove();

  listenToMyProfile();
  listenToUsersAndOnline();
  listenToStatuses();
  listenToIncomingCalls();
});

/* ===== البروفايل ===== */
function listenToMyProfile() {
  dbApi.onValue(dbApi.ref(db, `users/${currentUser.uid}`), async (snap) => {
    if (!snap.exists()) return;
    myProfile = snap.val();
    let city = myProfile.city || "";
    if (!city) {
      city = await detectAutoCountry();
      await dbApi.update(dbApi.ref(db, `users/${currentUser.uid}`), { city });
    }
    document.getElementById("profNameDisplay").innerText = myProfile.name || "مشترك";
    document.getElementById("profBioDisplay").innerText = myProfile.bio || "أهلاً بكم في واتساب صدفة حلوة";
    document.getElementById("profCountryBadge").innerText = `${city} ${getCountryFlag(city)}`;
    document.getElementById("profAvatarImg").src = myProfile.avatar || DEFAULT_AVATAR;
    document.getElementById("profCoverImg").src = myProfile.coverUrl || DEFAULT_COVER;
  });
}

document.getElementById("changeAvatarBtn").onclick = () => document.getElementById("profAvatarFile").click();
document.getElementById("changeCoverBtn").onclick = () => document.getElementById("profCoverFile").click();

async function handleProfileUpload(type, fileInput) {
  const file = fileInput.files[0];
  if (!file) return;
  const msgEl = document.getElementById("profMsg");
  msgEl.innerText = "جاري رفع الصورة إلى ImgBB...";
  msgEl.classList.remove("hidden");
  try {
    const url = await uploadToImgBB(file);
    await dbApi.update(dbApi.ref(db, `users/${currentUser.uid}`), type === "avatar" ? { avatar: url } : { coverUrl: url });
    msgEl.innerText = "تم تحديث الصورة بنجاح!";
  } catch (e) {
    msgEl.innerText = "فشل الرفع: " + e.message;
  } finally {
    fileInput.value = "";
  }
}

document.getElementById("profAvatarFile").onchange = (e) => handleProfileUpload("avatar", e.target);
document.getElementById("profCoverFile").onchange = (e) => handleProfileUpload("cover", e.target);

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
  dbApi.onValue(dbApi.ref(db, "users"), (snap) => {
    allUsersMap = snap.val() || {};
    renderUsersList();
  });
  dbApi.onValue(dbApi.ref(db, "online"), (snap) => {
    onlineMap = snap.val() || {};
    renderUsersList();
    if (activePeerUid) updatePeerHeader();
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
    return `
      <div class="wa-chat-item" data-uid="${uid}">
        <div class="wa-avatar-wrap">
          <img src="${escapeHtml(u.avatar || DEFAULT_AVATAR)}" onerror="this.src='${DEFAULT_AVATAR}'" class="wa-avatar">
          ${isOnline ? '<span class="wa-online-dot"></span>' : ""}
        </div>
        <div class="wa-chat-body">
          <div class="wa-chat-top">
            <span class="wa-chat-name">${escapeHtml(u.name || "مشترك")}</span>
            <span class="wa-chat-status-lbl ${isOnline ? "online" : ""}">${isOnline ? "متصل الآن" : "غير متصل"}</span>
          </div>
          <div class="wa-chat-preview">${escapeHtml(u.bio || "اضغط لبدء المحادثة")}</div>
        </div>
      </div>
    `;
  }).join("");

  box.querySelectorAll(".wa-chat-item").forEach((el) => {
    el.onclick = () => openChatRoom(el.dataset.uid);
  });
}

function updatePeerHeader() {
  const isOnline = !!onlineMap[activePeerUid];
  document.getElementById("peerStatus").innerText = isOnline ? "متصل الآن" : "غير متصل";
  document.getElementById("peerDot").classList.toggle("hidden", !isOnline);
}

function openChatRoom(peerUid) {
  activePeerUid = peerUid;
  const peer = allUsersMap[peerUid] || {};
  document.getElementById("peerName").innerText = peer.name || "مشترك";
  document.getElementById("peerAvatar").src = peer.avatar || DEFAULT_AVATAR;
  updatePeerHeader();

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
    const list = [];
    if (snap.exists()) snap.forEach((c) => list.push({ id: c.key, ...c.val() }));
    list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    if (!list.length) {
      box.innerHTML = `<div class="wa-info-banner">لا توجد حالات منشورة حالياً</div>`;
      return;
    }
    box.innerHTML = list.map((s) => `
      <div class="wa-status-card">
        <div class="wa-status-head">
          <div class="wa-avatar-wrap wa-status-ring" style="width: 44px; height: 44px;">
            <img src="${escapeHtml(s.avatar || DEFAULT_AVATAR)}" onerror="this.src='${DEFAULT_AVATAR}'" class="wa-avatar">
          </div>
          <div style="flex: 1;">
            <div style="font-weight: 700; font-size: 14px;">${escapeHtml(s.name)}</div>
            <div style="font-size: 11px; color: #667781;">${formatClock(s.timestamp)}</div>
          </div>
        </div>
        ${s.text ? `<div class="wa-status-text">${escapeHtml(s.text)}</div>` : ""}
        ${s.imageUrl ? `<img src="${escapeHtml(s.imageUrl)}" class="wa-status-img" onclick="window.open('${escapeHtml(s.imageUrl)}','_blank')">` : ""}
      </div>
    `).join("");
  });
}

/* ===== المكالمات المباشرة (WebRTC) ===== */
function setupPeerConnection(callPath, isCaller) {
  peerConn = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  });

  localStream.getTracks().forEach((tr) => peerConn.addTrack(tr, localStream));
  peerConn.ontrack = (ev) => {
    if (ev.streams && ev.streams[0]) {
      document.getElementById("remoteVideo").srcObject = ev.streams[0];
    }
  };

  const myNode = isCaller ? "callerCandidates" : "calleeCandidates";
  const peerNode = isCaller ? "calleeCandidates" : "callerCandidates";

  peerConn.onicecandidate = (ev) => {
    if (ev.candidate) dbApi.push(dbApi.ref(db, `${callPath}/${myNode}`), ev.candidate.toJSON());
  };

  dbApi.onChildAdded(dbApi.ref(db, `${callPath}/${peerNode}`), (snap) => {
    const c = snap.val();
    if (c && peerConn && peerConn.remoteDescription) {
      peerConn.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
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
      audio: true,
      video: withVideo ? { facingMode: "user" } : false
    });
    document.getElementById("localVideo").srcObject = localStream;

    activeCallPath = `calls/${activePeerUid}`;
    setupPeerConnection(activeCallPath, true);

    const offer = await peerConn.createOffer();
    await peerConn.setLocalDescription(offer);

    await dbApi.set(dbApi.ref(db, activeCallPath), {
      callerUid: currentUser.uid,
      callerName: (myProfile && myProfile.name) || "مشترك",
      video: !!withVideo,
      status: "ringing",
      offer: { type: offer.type, sdp: offer.sdp },
      timestamp: Date.now()
    });

    statusEl.innerText = "جاري الرنين بانتظار رد الطرف الآخر...";

    dbApi.onValue(dbApi.ref(db, `${activeCallPath}/answer`), async (snap) => {
      const ans = snap.val();
      if (ans && peerConn && !peerConn.remoteDescription) {
        await peerConn.setRemoteDescription(new RTCSessionDescription(ans));
        statusEl.innerText = "تم الاتصال بنجاح ✓";
      }
    });
  } catch (e) {
    statusEl.innerText = "تعذر بدء الاتصال: " + e.message;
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
      audio: true,
      video: pendingIncomingCall.video ? { facingMode: "user" } : false
    });
    document.getElementById("localVideo").srcObject = localStream;

    activeCallPath = `calls/${currentUser.uid}`;
    setupPeerConnection(activeCallPath, false);

    await peerConn.setRemoteDescription(new RTCSessionDescription(pendingIncomingCall.offer));
    const answer = await peerConn.createAnswer();
    await peerConn.setLocalDescription(answer);

    await dbApi.update(dbApi.ref(db, activeCallPath), {
      status: "connected",
      answer: { type: answer.type, sdp: answer.sdp }
    });
    statusEl.innerText = "تم الاتصال بنجاح ✓";
  } catch (e) {
    statusEl.innerText = "فشل الرد: " + e.message;
  }
};

document.getElementById("rejectCallBtn").onclick = async () => {
  document.getElementById("incomingCallBox").classList.add("hidden");
  pendingIncomingCall = null;
  await dbApi.remove(dbApi.ref(db, `calls/${currentUser.uid}`));
};

async function endCall(silent) {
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
  document.getElementById("localVideo").srcObject = null;
  document.getElementById("remoteVideo").srcObject = null;
  if (!silent) {
    document.getElementById("callStatusText").innerText = "تم إنهاء المكالمة";
  }
}

document.getElementById("endCallBtn").onclick = () => endCall(false);
