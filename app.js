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

/* WebRTC */
let localStream = null;
let peerConn = null;
let activeCallPath = null;
let pendingIncomingCall = null;
let iceQueue = [];
let activeCallAnswerRef = null;
let activePeerCandRef = null;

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
  } catch (err) {
    document.getElementById("usersListContainer").innerHTML =
      `<div class="wa-info-banner" style="color:#c0392b;">خطأ في الاتصال: ${err.message}</div>`;
  }
});

/* ===== البروفايل (يعرض ملفك أو ملف أي مستخدم) ===== */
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

  /* عرض حالات هذا المستخدم داخل بروفايله */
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
    return `
      <div class="wa-chat-item">
        <div class="wa-avatar-wrap" data-prof="${uid}" title="عرض البروفايل">
          <img src="${escapeHtml(u.avatar || DEFAULT_AVATAR)}" onerror="this.src='${DEFAULT_AVATAR}'" class="wa-avatar">
          ${isOnline ? '<span class="wa-online-dot"></span>' : ""}
        </div>
        <div class="wa-chat-body" data-chat="${uid}">
          <div class="wa-chat-top">
            <span class="wa-chat-name">${escapeHtml(u.name || "مشترك")}</span>
            <span class="wa-chat-status-lbl ${isOnline ? "online" : ""}">${isOnline ? "متصل الآن" : "غير متصل"}</span>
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

/* ===== المكالمات المباشرة (مع إصلاح الصوت و ICE Queue) ===== */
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
  peerConn = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" },
      { urls: "stun:stun2.l.google.com:19302" }
    ]
  });

  localStream.getTracks().forEach((tr) => peerConn.addTrack(tr, localStream));

  peerConn.ontrack = (ev) => {
    const stream = ev.streams && ev.streams[0];
    if (!stream) return;
    const remoteVid = document.getElementById("remoteVideo");
    const remoteAud = document.getElementById("remoteAudio");
    remoteVid.srcObject = stream;
    remoteAud.srcObject = stream;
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

    activeCallAnswerRef = dbApi.ref(db, `${activeCallPath}/answer`);
    dbApi.onValue(activeCallAnswerRef, async (snap) => {
      const ans = snap.val();
      if (ans && peerConn && !peerConn.remoteDescription) {
        await peerConn.setRemoteDescription(new RTCSessionDescription(ans));
        await flushIceQueue();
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
      audio: { echoCancellation: true, noiseSuppression: true },
      video: pendingIncomingCall.video ? { facingMode: "user" } : false
    });
    document.getElementById("localVideo").srcObject = localStream;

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
    statusEl.innerText = "فشل الرد: " + e.message;
  }
};

document.getElementById("rejectCallBtn").onclick = async () => {
  document.getElementById("incomingCallBox").classList.add("hidden");
  pendingIncomingCall = null;
  await dbApi.remove(dbApi.ref(db, `calls/${currentUser.uid}`));
};

async function endCall(silent) {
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
  iceQueue = [];
  document.getElementById("localVideo").srcObject = null;
  document.getElementById("remoteVideo").srcObject = null;
  document.getElementById("remoteAudio").srcObject = null;
  if (!silent) {
    document.getElementById("callStatusText").innerText = "تم إنهاء المكالمة";
  }
}

document.getElementById("endCallBtn").onclick = () => endCall(false);
