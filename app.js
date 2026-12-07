/*
 * بوابة تسليم الدفتر التفاعلي — منطق الواجهة.
 * Developer attribution: Mahmoud Rapea
 */
(() => {
  "use strict";

  // ───────────── الإعدادات ─────────────
  const BUCKET = "student-submissions";
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const PAGE_SIZE = 1000; // الحد الافتراضي لعدد الصفوف في طلب Supabase الواحد.
  const RESEND_WAIT_SECONDS = 60;
  const MIN_CODE_LENGTH = 6;
  const MIME_TYPES = {
    pdf: "application/pdf",
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png"
  };
  const AUTH_FORMS = { credentials: "authForm", verify: "verifyForm", reset: "resetForm" };
  const EMPTY_TABLE = '<tr><td colspan="6">لا توجد بيانات للعرض.</td></tr>';

  const configured = Boolean(window.SUPABASE_URL && window.SUPABASE_ANON_KEY) &&
    !window.SUPABASE_URL.includes("YOUR_") && !window.SUPABASE_ANON_KEY.includes("YOUR_");
  const client = configured && window.supabase
    ? window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY)
    : null;

  const PAGE = document.body.dataset.page || "home"; // home | student | staff
  const HOME_URL = "index.html";
  const DASHBOARD_URL = { student: "student.html", coordinator: "staff.html" };
  const FLASH_KEY = "portalFlash";

  const state = {
    audience: "student",
    mode: "login",
    user: null,
    role: null,
    pendingEmail: "",
    recoveryVerified: false,
    rows: [],
    uploading: false
  };

  // ───────────── أدوات عامة ─────────────
  const $ = (id) => document.getElementById(id);
  const $opt = (id) => document.getElementById(id); // قد يعود null في الصفحات التي لا تحتوي العنصر.

  // انتقال سلس بين الصفحات: تلاشٍ قصير ثم تحويل.
  function navigate(url) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.body.classList.add("leaving");
    if (reduced) { window.location.replace(url); return; }
    setTimeout(() => window.location.replace(url), 260);
  }

  // عدّاد متحرك للأرقام.
  function countUp(element) {
    if (!element) return;
    const target = Number(String(element.textContent).replace(/[^\d.]/g, ""));
    if (!Number.isFinite(target) || !/\d/.test(element.textContent) || target === 0 ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const suffix = String(element.textContent).replace(/[\d.\s]/g, "");
    const start = performance.now(), duration = 800;
    const step = (now) => {
      const k = Math.min(1, (now - start) / duration);
      element.textContent = Math.round(target * (1 - Math.pow(1 - k, 3))) + suffix;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // رسالة تُعرض مرة واحدة في صفحة الحساب بعد التحويل إليها.
  function setFlash(kind, title, text) {
    try { sessionStorage.setItem(FLASH_KEY, JSON.stringify({ kind, title, text })); } catch (_) { /* التخزين غير متاح */ }
  }
  function showFlash() {
    try {
      const raw = sessionStorage.getItem(FLASH_KEY);
      if (!raw) return;
      sessionStorage.removeItem(FLASH_KEY);
      const { kind, title, text } = JSON.parse(raw);
      showResultDialog(kind, title, text);
    } catch (_) { /* تجاهل */ }
  }

  function show(id) {
    const element = $(id);
    element.classList.remove("hidden", "motion-enter");
    void element.offsetWidth; // إعادة تشغيل حركة الدخول.
    element.classList.add("motion-enter");
  }

  function hide(id) {
    $(id).classList.add("hidden");
  }

  function setMessage(id, text, isError = false) {
    const element = $(id);
    element.textContent = text;
    element.style.color = isError ? "#b42318" : "#315b40";
  }

  function scrollToSection(id) {
    $(id).scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function escapeHtml(value) {
    const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return String(value).replace(/[&<>"']/g, (char) => entities[char]);
  }

  const formatDate = (value) => new Date(value).toLocaleString("ar-EG");
  const statusLabel = (status) => (status === "reviewed" ? "تمت المراجعة" : "تم الاستلام");

  function toLatinDigits(value) {
    return String(value)
      .replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x0660)
      .replace(/[۰-۹]/g, (digit) => digit.charCodeAt(0) - 0x06F0);
  }

  const normalizeCode = (value) => toLatinDigits(value).replace(/\D/g, "");

  // يجعل البحث يتجاهل اختلاف الهمزات والتشكيل ونوع الأرقام.
  function normalizeSearch(value) {
    return toLatinDigits(value || "")
      .toLowerCase()
      .replace(/[ً-ْـ]/g, "")
      .replace(/[أإآ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .trim();
  }

  const ERROR_MESSAGES = [
    [/failed to fetch|networkerror|network request failed|load failed/i, "تعذر الاتصال بالخادم. تحقق من الإنترنت ثم حاول مرة أخرى."],
    [/expired or is invalid/i, "الكود غير صحيح أو انتهت صلاحيته. استخدم أحدث رسالة أو اطلب كودًا جديدًا."],
    [/rate limit|security purposes|too many/i, "طلبات كثيرة. انتظر قليلًا ثم حاول مرة أخرى."],
    [/error sending|email address not authorized/i, "تعذر إرسال الإيميل حاليًا. تواصل مع منسق المقرر."],
    [/invalid login credentials/i, "البريد الإلكتروني أو كلمة المرور غير صحيحة."],
    [/database error saving new user/i, "تعذر إنشاء الحساب. قد يكون الرقم الجامعي مسجلًا من قبل."],
    [/already (been )?registered/i, "هذا البريد مسجل بالفعل. سجّل الدخول بدلًا من إنشاء حساب جديد."],
    [/should be different/i, "اختر كلمة مرور مختلفة عن القديمة."],
    [/password should|weak password/i, "كلمة المرور ضعيفة. اختر كلمة أطول تحتوي على حروف وأرقام."],
    [/json object requested/i, "لم يتم حفظ التعديل. تأكد من صلاحيات الحساب."],
    [/row-level security|not authorized|permission denied/i, "لا تملك صلاحية تنفيذ هذه العملية. سجّل الدخول مرة أخرى ثم أعد المحاولة."],
    [/jwt|token.*expired|not authenticated|session missing/i, "انتهت جلسة الدخول. سجّل الدخول مرة أخرى ثم أعد المحاولة."],
    [/payload too large|exceeded the maximum|too large/i, "حجم الملف أكبر من المسموح به."],
    [/mime type|not supported|invalid.*type/i, "نوع الملف غير مدعوم. استخدم PDF أو Word أو صورة."]
  ];

  function translateError(error) {
    if (error?.code === "otp_expired") return ERROR_MESSAGES[1][1];
    const raw = String(error?.message || error || "");
    const match = ERROR_MESSAGES.find(([pattern]) => pattern.test(raw));
    return match ? match[1] : raw || "حدث خطأ، حاول مرة أخرى.";
  }

  function requireClient() {
    if (client) return;
    throw new Error(configured
      ? "تعذر تحميل مكتبة الاتصال. تحقق من الإنترنت ثم حدّث الصفحة."
      : "لم يتم إعداد الاتصال بالخادم. أضف بيانات المشروع في config.js.");
  }

  // يمنع الضغط المتكرر على الزر ويعرض الخطأ في مكانه.
  async function runWithButton(buttonId, messageId, task) {
    const button = $(buttonId);
    if (button.disabled) return;
    button.disabled = true;
    try {
      requireClient();
      await task();
    } catch (error) {
      setMessage(messageId, translateError(error), true);
    } finally {
      button.disabled = false;
    }
  }

  // ───────────── نافذة النتيجة ─────────────
  const RESULT_ICONS = {
    success: '<svg viewBox="0 0 52 52" aria-hidden="true"><circle class="rd-circle" cx="26" cy="26" r="24" fill="none"/><path class="rd-mark" fill="none" d="M14 27l8 8 16-17"/></svg>',
    error: '<svg viewBox="0 0 52 52" aria-hidden="true"><circle class="rd-circle" cx="26" cy="26" r="24" fill="none"/><path class="rd-mark" fill="none" d="M17 17l18 18M35 17L17 35"/></svg>'
  };
  let focusBeforeDialog = null;

  function showResultDialog(kind, title, text = "") {
    const overlay = $("resultOverlay");
    overlay.dataset.kind = kind;
    $("resultTitle").textContent = title;
    $("resultText").textContent = text;
    $("resultText").classList.toggle("hidden", !text);
    $("resultIcon").innerHTML = RESULT_ICONS[kind];
    focusBeforeDialog = document.activeElement;
    overlay.classList.remove("hidden");
    void overlay.offsetWidth;
    overlay.classList.add("open");
    $("resultClose").focus();
  }

  function closeResultDialog() {
    $("resultOverlay").classList.remove("open");
    hide("resultOverlay");
    focusBeforeDialog?.focus?.();
  }

  // ───────────── واجهة الدخول ─────────────
  function createCooldown(buttonId) {
    const button = $opt(buttonId);
    if (!button) return { reset() {}, start() {} };
    const idleLabel = button.textContent;
    let timer = null;

    function reset() {
      clearInterval(timer);
      button.disabled = false;
      button.textContent = idleLabel;
    }

    function start() {
      reset();
      let left = RESEND_WAIT_SECONDS;
      const tick = () => { button.textContent = `إعادة الإرسال بعد ${left} ثانية`; };
      button.disabled = true;
      tick();
      timer = setInterval(() => {
        left -= 1;
        if (left > 0) tick();
        else reset();
      }, 1000);
    }

    return { start, reset };
  }

  const verifyCooldown = createCooldown("resendCode");
  const resetCooldown = createCooldown("resendReset");

  function setAuthView(view) {
    Object.entries(AUTH_FORMS).forEach(([name, id]) => (name === view ? show(id) : hide(id)));
  }

  function hidePasswords() {
    [["showPassword", "password"], ["showNewPassword", "newPassword"]].forEach(([toggle, input]) => {
      $(toggle).checked = false;
      $(input).type = "password";
    });
  }

  function setAuthMode(mode) {
    const isStaff = state.audience === "coordinator";
    state.mode = isStaff ? "login" : mode;
    const isRegister = state.mode === "register";

    setAuthView("credentials");
    hidePasswords();
    $("authSection").classList.toggle("staff-auth", isStaff);
    $("authEyebrow").textContent = isStaff ? "بوابة الإدارة الأكاديمية" : "بوابة الطالب";
    $("tabs").classList.toggle("hidden", isStaff);
    $("loginTab").classList.toggle("active", !isRegister);
    $("registerTab").classList.toggle("active", isRegister);
    $("registerFields").classList.toggle("hidden", !isRegister);
    $("forgotPassword").classList.toggle("hidden", isRegister);
    $("authTitle").textContent = isStaff ? "دخول منسق المقرر" : isRegister ? "إنشاء حساب طالب" : "تسجيل دخول الطالب";
    $("authSubmit").textContent = isRegister ? "إنشاء الحساب" : "تسجيل الدخول";

    // شرط الطول للحسابات الجديدة فقط، حتى لا يمنع دخول حساب قديم.
    const password = $("password");
    password.autocomplete = isRegister ? "new-password" : "current-password";
    password.placeholder = isRegister ? "ثمانية أحرف على الأقل" : "كلمة المرور";
    if (isRegister) password.setAttribute("minlength", "8");
    else password.removeAttribute("minlength");

    setMessage("authMessage", "");
  }

  // إلغاء استعادة لم تكتمل حتى لا يبقى المستخدم داخلًا دون تغيير كلمته.
  async function abandonRecovery() {
    if (!state.recoveryVerified) return;
    state.recoveryVerified = false;
    await client.auth.signOut();
  }

  function openPortal(audience) {
    if (state.user && state.role === audience) {
      showDashboard(audience);
      return;
    }
    abandonRecovery();
    state.audience = audience;
    $("authForm").reset();
    show("authSection");
    setAuthMode("login");
    scrollToSection("authSection");
  }

  function showVerifyStep(email) {
    state.pendingEmail = email;
    if ($("authSection").classList.contains("hidden")) show("authSection");
    setAuthView("verify");
    hide("tabs");
    scrollToSection("authSection");
    $("authTitle").textContent = "تأكيد البريد الإلكتروني";
    $("verifyEmail").textContent = email;
    $("otpCode").value = "";
    setMessage("verifyMessage", "");
    verifyCooldown.reset();
    $("otpCode").focus();
  }

  function showResetStep(email) {
    state.pendingEmail = email;
    state.recoveryVerified = false;
    $("resetForm").reset();
    $("resetCode").disabled = false;
    hidePasswords();
    setAuthView("reset");
    hide("tabs");
    $("authTitle").textContent = "استعادة كلمة المرور";
    $("resetEmail").textContent = email;
    setMessage("resetMessage", "");
    resetCooldown.reset();
    $("resetCode").focus();
  }

  async function register(email, password) {
    const fullName = $("studentName").value.trim();
    const studentNumber = toLatinDigits($("studentNumber").value.trim());
    const studyYear = $("studentYear").value.trim();
    if (!fullName || !studentNumber || !studyYear) throw new Error("أكمل بيانات الطالب كلها.");

    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName, student_number: studentNumber, study_year: studyYear } }
    });
    if (error) throw error;
    if (data.session) {
      await loadSession("student");
      return;
    }
    // Supabase لا يرسل كودًا لبريد مسجل ومؤكد من قبل.
    if (data.user?.identities?.length === 0) {
      throw new Error("هذا البريد مسجل بالفعل. سجّل الدخول بدلًا من إنشاء حساب جديد.");
    }
    showVerifyStep(email);
    verifyCooldown.start();
  }

  async function login(email, password) {
    const { error } = await client.auth.signInWithPassword({ email, password });
    if (error && (error.code === "email_not_confirmed" || /email not confirmed/i.test(error.message))) {
      showVerifyStep(email);
      setMessage("verifyMessage", "حسابك لم يتأكد بعد. اكتب الكود الذي وصلك، أو اضغط «إعادة إرسال الكود».", true);
      return;
    }
    if (error) throw error;
    await loadSession(state.audience);
  }

  function handleCredentials(event) {
    event.preventDefault();
    runWithButton("authSubmit", "authMessage", async () => {
      const email = $("email").value.trim();
      const password = $("password").value;
      if (state.mode === "register") await register(email, password);
      else await login(email, password);
    });
  }

  function handleVerify(event) {
    event.preventDefault();
    runWithButton("verifySubmit", "verifyMessage", async () => {
      const token = normalizeCode($("otpCode").value);
      if (token.length < MIN_CODE_LENGTH) throw new Error("اكتب الكود كاملًا كما وصلك في الإيميل.");
      setMessage("verifyMessage", "جارٍ التأكيد...");
      const { error } = await client.auth.verifyOtp({ email: state.pendingEmail, token, type: "email" });
      if (error) throw error;
      verifyCooldown.reset();
      setFlash("success", "تم تأكيد حسابك", "يمكنك الآن رفع الدفتر التفاعلي.");
      await loadSession(state.audience);
    });
  }

  function handleForgotPassword() {
    const emailInput = $("email");
    const email = emailInput.value.trim();
    if (!email || !emailInput.checkValidity()) {
      setMessage("authMessage", "اكتب بريدك الإلكتروني أولًا ثم اضغط «نسيت كلمة المرور؟».", true);
      emailInput.focus();
      return;
    }
    runWithButton("forgotPassword", "authMessage", async () => {
      const { error } = await client.auth.resetPasswordForEmail(email);
      if (error) throw error;
      showResetStep(email);
      resetCooldown.start();
    });
  }

  function handleReset(event) {
    event.preventDefault();
    runWithButton("resetSubmit", "resetMessage", async () => {
      setMessage("resetMessage", "جارٍ الحفظ...");
      // الكود يُستخدم مرة واحدة؛ لو فشل حفظ كلمة المرور لا نطلبه من جديد.
      if (!state.recoveryVerified) {
        const token = normalizeCode($("resetCode").value);
        if (token.length < MIN_CODE_LENGTH) throw new Error("اكتب الكود كاملًا كما وصلك في الإيميل.");
        const { error } = await client.auth.verifyOtp({ email: state.pendingEmail, token, type: "recovery" });
        if (error) throw error;
        state.recoveryVerified = true;
        $("resetCode").disabled = true;
      }
      const { error } = await client.auth.updateUser({ password: $("newPassword").value });
      if (error) throw error;
      state.recoveryVerified = false;
      resetCooldown.reset();
      setFlash("success", "تم تغيير كلمة المرور", "استخدم كلمة المرور الجديدة في المرات القادمة.");
      await loadSession(state.audience);
    });
  }

  function bindResend(buttonId, messageId, cooldown, send) {
    $(buttonId).addEventListener("click", async () => {
      $(buttonId).disabled = true;
      try {
        requireClient();
        const { error } = await send();
        if (error) throw error;
        setMessage(messageId, "أرسلنا كودًا جديدًا. استخدم أحدث رسالة.");
        cooldown.start();
      } catch (error) {
        setMessage(messageId, translateError(error), true);
        cooldown.reset();
      }
    });
  }

  function bindPasswordToggle(checkboxId, inputId) {
    $(checkboxId).addEventListener("change", (event) => {
      $(inputId).type = event.target.checked ? "text" : "password";
    });
  }

  // ───────────── الجلسة ─────────────
  // في الصفحة الرئيسية ننتقل لصفحة الحساب المستقلة؛ وفي صفحات الحساب لا شيء يلزم.
  function showDashboard(role) {
    if (PAGE === "home") navigate(DASHBOARD_URL[role] || DASHBOARD_URL.student);
  }

  async function loadSession(expectedRole = null) {
    const { data: { user } } = await client.auth.getUser();
    if (!user) return false;
    const { data: profile, error } = await client.from("profiles")
      .select("full_name, role")
      .eq("id", user.id)
      .single();
    if (error) throw error;

    if (expectedRole && profile.role !== expectedRole) {
      await client.auth.signOut();
      clearSessionData();
      if (PAGE !== "home") {
        setFlash("error", "لا تملك صلاحية دخول هذه الصفحة", "سجّل الدخول بالحساب المناسب من الصفحة الرئيسية.");
        navigate(HOME_URL);
        return false;
      }
      setAuthMode("login");
      const mismatch = expectedRole === "coordinator"
        ? "هذا الحساب ليس لديه صلاحية دخول لوحة الدكتور. استخدم حساب المنسق المعتمد."
        : "هذا حساب دكتور. ادخل من بطاقة «تسجيل دخول الدكتور».";
      setMessage("authMessage", mismatch, true);
      setMessage(expectedRole === "coordinator" ? "staffLoginMsg" : "studentLoginMsg", mismatch, true);
      return false;
    }

    state.user = user;
    state.role = profile.role;
    state.audience = profile.role;

    if (PAGE === "home") {
      showDashboard(profile.role); // يحوّل إلى صفحة الحساب
      return true;
    }

    if (profile.role === "coordinator") {
      await loadCoordinatorDashboard();
    } else {
      $("studentWelcome").textContent = profile.full_name || "طالب";
      await Promise.all([loadMySubmissions(), loadStudentDeadline(), loadStudentNotifications()]);
    }
    return true;
  }

  // يمسح بيانات المستخدم السابق من الصفحة.
  function clearSessionData() {
    state.user = null;
    state.role = null;
    state.rows = [];
    ["uploadForm", "deadlineForm", "authForm", "studentLoginForm", "staffLoginForm"].forEach((id) => $opt(id)?.reset());
    if ($opt("submissionSearch")) $("submissionSearch").value = "";
    if ($opt("statusFilter")) $("statusFilter").value = "all";
    if ($opt("allSubmissions")) $("allSubmissions").innerHTML = EMPTY_TABLE;
    ["statusSummary", "mySubmissions", "studentNotifications", "studentDeadlineText", "studentWelcome"].forEach((id) => {
      if ($opt(id)) $(id).textContent = "";
    });
    ["totalCount", "reviewCount", "reviewedCount", "studentCount"].forEach((id) => {
      if ($opt(id)) $(id).textContent = "—";
    });
    ["uploadMessage", "staffMessage", "deadlineMessage", "studentLoginMsg", "staffLoginMsg"].forEach((id) => {
      if ($opt(id)) setMessage(id, "");
    });
  }

  async function logout() {
    try { if (client) await client.auth.signOut(); } finally {
      clearSessionData();
      navigate(HOME_URL);
    }
  }

  // ───────────── لوحة الطالب ─────────────
  const fetchDeadline = () => client.from("portal_settings")
    .select("deadline, allow_late_submissions")
    .eq("id", true)
    .maybeSingle();

  function validateFile(file) {
    if (!file) throw new Error("اختر ملف الدفتر التفاعلي.");
    if (!file.size) throw new Error("الملف فارغ. اختر ملفًا آخر.");
    if (file.size > MAX_FILE_BYTES) throw new Error("حجم الملف يجب ألا يتجاوز 20 ميجابايت.");
    const extension = file.name.split(".").pop().toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(MIME_TYPES, extension)) {
      throw new Error("نوع الملف غير مسموح. الصيغ المسموحة: PDF وWord والصور.");
    }
    return extension;
  }

  async function assertSubmissionOpen() {
    const { data, error } = await fetchDeadline();
    if (error) throw error;
    const expired = data?.deadline && Date.now() > new Date(data.deadline).getTime();
    if (expired && !data.allow_late_submissions) {
      throw new Error("انتهى موعد التسليم، يرجى التواصل مع منسق المقرر.");
    }
  }

  async function submitNotebook(file) {
    const extension = validateFile(file);
    await assertSubmissionOpen();

    // بعض الهواتف لا ترسل نوع الملف، فنحدده من الامتداد.
    const type = MIME_TYPES[extension];
    const body = file.type === type ? file : new File([file], file.name, { type });
    const path = `${state.user.id}/${Date.now()}-notebook.${extension}`;
    const upload = await client.storage.from(BUCKET).upload(path, body, { upsert: false });
    if (upload.error) throw upload.error;

    // select().single() يؤكد أن السطر حُفظ فعلًا قبل إظهار النجاح.
    const { data, error } = await client.from("submissions")
      .insert({ student_id: state.user.id, notebook_path: path, status: "submitted" })
      .select("id")
      .single();
    if (error) throw error;
    if (!data?.id) throw new Error("لم يتم تأكيد حفظ التسليم في قاعدة البيانات.");
  }

  async function handleUpload(event) {
    event.preventDefault();
    if (state.uploading) return;
    if (!client || !state.user) {
      showResultDialog("error", "تعذر إرسال الدفتر", "سجّل الدخول أولًا ثم أعد المحاولة.");
      return;
    }
    const button = $("uploadSubmit");
    const idleLabel = button.textContent;
    state.uploading = true;
    button.disabled = true;
    button.classList.add("is-loading");
    button.textContent = "جاري الإرسال...";
    setMessage("uploadMessage", "جاري الإرسال...");
    try {
      await submitNotebook($("notebookFile").files[0]);
      setMessage("uploadMessage", "");
      $("uploadForm").reset();
      showResultDialog("success", "تم تسليم الدفتر بنجاح", "تم رفع الملف وحفظ بيانات التسليم. يمكنك متابعة الحالة من «تسليماتي السابقة».");
      await loadMySubmissions();
    } catch (error) {
      setMessage("uploadMessage", translateError(error), true);
      showResultDialog("error", "تعذر تسليم الدفتر", translateError(error));
    } finally {
      state.uploading = false;
      button.disabled = false;
      button.classList.remove("is-loading");
      button.textContent = idleLabel;
    }
  }

  async function loadMySubmissions() {
    if (!state.user) return;
    const { data, error } = await client.from("submissions")
      .select("id, created_at, status, review_note")
      .eq("student_id", state.user.id)
      .order("created_at", { ascending: false });
    const host = $("mySubmissions");
    if (error) {
      host.textContent = translateError(error);
      return;
    }
    host.innerHTML = data.length
      ? data.map((item) => `
          <div class="submission-item">
            <span>${formatDate(item.created_at)}</span>
            <span class="status">${statusLabel(item.status)}</span>
            ${item.review_note ? `<div class="doctor-note"><strong><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>ملاحظة الدكتور</strong><p>${escapeHtml(item.review_note)}</p></div>` : ""}
          </div>`).join("")
      : '<p class="muted">لم ترسل أي ملفات حتى الآن.</p>';
  }

  async function loadStudentDeadline() {
    const { data, error } = await fetchDeadline();
    const element = $("studentDeadlineText");
    if (error) {
      element.textContent = "تعذر تحميل موعد التسليم.";
      return;
    }
    if (!data?.deadline) {
      element.textContent = "لم يحدد الدكتور موعدًا نهائيًا بعد.";
      return;
    }
    let note = "التسليم متاح حتى الموعد المحدد.";
    if (new Date(data.deadline).getTime() < Date.now()) {
      note = data.allow_late_submissions ? "انتهى الموعد، والتسليم المتأخر مسموح." : "انتهى موعد التسليم.";
    }
    element.textContent = `آخر موعد للتسليم: ${formatDate(data.deadline)} — ${note}`;
  }

  async function loadStudentNotifications() {
    if (!state.user) return;
    const { data, error } = await client.from("notifications")
      .select("id, title, message, is_read, created_at")
      .eq("user_id", state.user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const host = $("studentNotifications");
    if (error) {
      host.textContent = "تعذر تحميل الإشعارات.";
      return;
    }
    host.innerHTML = data.length
      ? data.map((item) => `
          <div class="notification-item ${item.is_read ? "" : "unread"}">
            <strong>${escapeHtml(item.title)}</strong>
            <div>${escapeHtml(item.message)}</div>
            <small>${formatDate(item.created_at)}</small>
          </div>`).join("")
      : '<p class="muted">لا توجد إشعارات حتى الآن.</p>';

    const unread = data.filter((item) => !item.is_read).map((item) => item.id);
    if (unread.length) await client.from("notifications").update({ is_read: true }).in("id", unread);
  }

  // ───────────── لوحة المنسق ─────────────
  async function fetchAllSubmissions() {
    const rows = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await client.from("submissions")
        .select("id, created_at, status, assignment_path, notebook_path, review_note, profiles!student_id(full_name, student_number, study_year)")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;
      rows.push(...data);
      if (data.length < PAGE_SIZE) return rows;
    }
  }

  function countByStatus() {
    const total = state.rows.length;
    const reviewed = state.rows.filter((row) => row.status === "reviewed").length;
    return { total, reviewed, pending: total - reviewed };
  }

  function renderStats() {
    const { total, reviewed, pending } = countByStatus();
    const percent = total ? Math.round((reviewed / total) * 100) : 0;
    $("totalCount").textContent = total;
    $("reviewCount").textContent = pending;
    $("reviewedCount").textContent = reviewed;
    $("statusSummary").innerHTML = [
      [total, "إجمالي التسليمات"],
      [pending, "بانتظار المراجعة"],
      [reviewed, "تمت مراجعتها"],
      [`${percent}%`, "نسبة المراجعة"]
    ].map(([value, label]) => `<div><strong>${value}</strong><span>${label}</span></div>`).join("");
  }

  function animateStats() {
    ["totalCount", "reviewCount", "reviewedCount"].forEach((id) => countUp($opt(id)));
    document.querySelectorAll("#statusSummary strong").forEach(countUp);
  }

  function fileButton(path, label) {
    return path ? `<button type="button" class="text-btn" data-file="${escapeHtml(path)}">${label}</button>` : "";
  }

  function renderRows() {
    const term = normalizeSearch($("submissionSearch").value);
    const status = $("statusFilter").value;
    const rows = state.rows.filter((row) => {
      const matchesTerm = !term ||
        normalizeSearch(row.profiles?.full_name).includes(term) ||
        normalizeSearch(row.profiles?.student_number).includes(term);
      return matchesTerm && (status === "all" || row.status === status);
    });

    $("allSubmissions").innerHTML = rows.map((row) => `
      <tr>
        <td>${escapeHtml(row.profiles?.full_name || "—")}</td>
        <td>${escapeHtml(row.profiles?.student_number || "—")}</td>
        <td>${escapeHtml(row.profiles?.study_year || "—")}</td>
        <td>${fileButton(row.notebook_path, "فتح الدفتر")}</td>
        <td><span class="status">${statusLabel(row.status)}</span>${row.review_note ? `<div class="note-preview" title="${escapeHtml(row.review_note)}">${escapeHtml(row.review_note)}</div>` : ""}</td>
        <td><button type="button" class="text-btn" data-review="${escapeHtml(row.id)}">${row.review_note ? "تعديل الملاحظة" : "كتابة ملاحظة / مراجعة"}</button></td>
      </tr>`).join("") || '<tr><td colspan="6">لا توجد نتائج مطابقة.</td></tr>';
  }

  async function loadCoordinatorDashboard() {
    $("allSubmissions").innerHTML = '<tr><td colspan="6">جارٍ تحميل التسليمات...</td></tr>';
    setMessage("staffMessage", "");
    try {
      const rows = await fetchAllSubmissions();
      if (!state.user) return;
      state.rows = rows;
      renderStats();
      animateStats();
      renderRows();
      const { count } = await client.from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "student");
      $("studentCount").textContent = count ?? "—";
      countUp($("studentCount"));
    } catch (error) {
      $("allSubmissions").innerHTML = '<tr><td colspan="6">تعذر تحميل التسليمات.</td></tr>';
      setMessage("staffMessage", translateError(error), true);
    }
    await loadCoordinatorDeadline();
  }

  async function loadCoordinatorDeadline() {
    const { data, error } = await fetchDeadline();
    if (error || !data) {
      setMessage("deadlineMessage", error ? translateError(error) : "تعذر تحميل إعدادات الموعد.", true);
      return;
    }
    let value = "";
    if (data.deadline) {
      const date = new Date(data.deadline);
      value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    $("deadlineInput").value = value;
    $("allowLateInput").checked = Boolean(data.allow_late_submissions);
  }

  function handleDeadline(event) {
    event.preventDefault();
    runWithButton("deadlineSubmit", "deadlineMessage", async () => {
      const value = $("deadlineInput").value;
      if (!value) throw new Error("اختر تاريخ ووقت الانتهاء.");
      const { error } = await client.rpc("set_portal_deadline", {
        p_deadline: new Date(value).toISOString(),
        p_allow_late: $("allowLateInput").checked
      });
      if (error) throw error;
      await loadCoordinatorDeadline();
      setMessage("deadlineMessage", "تم حفظ موعد التسليم بنجاح.");
    });
  }

  async function openFile(path) {
    // نفتح التبويب أثناء الضغطة نفسها، وإلا يمنعه المتصفح كنافذة منبثقة.
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    const { data, error } = await client.storage.from(BUCKET).createSignedUrl(path, 300);
    if (error) {
      tab?.close();
      throw error;
    }
    if (tab) tab.location.replace(data.signedUrl);
    else window.location.assign(data.signedUrl);
  }

  // ───────────── نافذة ملاحظة الدكتور ─────────────
  const NOTE_MAX = 1000;
  let noteBusy = false;

  function closeNoteDialog() {
    const overlay = $("noteOverlay");
    overlay.classList.remove("open");
    setTimeout(() => overlay.classList.add("hidden"), 250);
    noteBusy = false;
    noteReturnFocus?.focus?.();
  }
  let noteReturnFocus = null;
  let noteSave = null;

  function updateNoteCounter() {
    const length = $("noteInput").value.length;
    $("noteCounter").textContent = `${length} / ${NOTE_MAX}`;
    $("noteCounter").classList.toggle("near", length > NOTE_MAX * 0.9);
  }

  function openNoteDialog(row, save) {
    noteReturnFocus = document.activeElement;
    noteSave = save;
    const profile = row?.profiles || {};
    $("noteStudent").textContent = [profile.full_name || "الطالب", profile.student_number].filter(Boolean).join(" — ");
    $("noteInput").value = row?.review_note || "";
    $("noteTitle").textContent = row?.review_note ? "تعديل ملاحظة الدكتور" : "ملاحظة الدكتور للطالب";
    setMessage("noteMessage", "");
    updateNoteCounter();
    const overlay = $("noteOverlay");
    overlay.classList.remove("hidden");
    void overlay.offsetWidth;
    overlay.classList.add("open");
    setTimeout(() => $("noteInput").focus(), 60);
  }

  async function submitNote(event) {
    event.preventDefault();
    if (noteBusy || !noteSave) return;
    noteBusy = true;
    const button = $("noteSave");
    button.disabled = true;
    button.classList.add("is-loading");
    setMessage("noteMessage", "");
    try {
      await noteSave($("noteInput").value.trim());
      closeNoteDialog();
    } catch (error) {
      setMessage("noteMessage", translateError(error), true);
      noteBusy = false;
    } finally {
      button.disabled = false;
      button.classList.remove("is-loading");
    }
  }

  function reviewSubmission(id) {
    const row = state.rows.find((item) => String(item.id) === id);
    openNoteDialog(row, async (note) => {
      const { error } = await client.from("submissions")
        .update({ status: "reviewed", review_note: note || null })
        .eq("id", id)
        .select("id")
        .single();
      if (error) throw error;
      await loadCoordinatorDashboard();
      setMessage("staffMessage", "تم حفظ المراجعة وإرسال الملاحظة للطالب.");
    });
  }

  async function handleTableClick(event) {
    const button = event.target.closest("button[data-file], button[data-review]");
    if (!button) return;
    setMessage("staffMessage", "");
    try {
      if (button.dataset.file) await openFile(button.dataset.file);
      else await reviewSubmission(button.dataset.review);
    } catch (error) {
      setMessage("staffMessage", translateError(error), true);
    }
  }

  // علامة ' تمنع برنامج الجداول من تنفيذ النص كمعادلة.
  function toCsvCell(value) {
    let text = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    const header = ["الطالب", "الرقم الجامعي", "الفرقة", "الحالة", "تاريخ التسليم", "ملاحظات الدكتور"];
    const body = state.rows.map((row) => [
      row.profiles?.full_name,
      row.profiles?.student_number,
      row.profiles?.study_year,
      statusLabel(row.status),
      formatDate(row.created_at),
      row.review_note
    ]);
    const csv = "﻿" + [header, ...body].map((cells) => cells.map(toCsvCell).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "sports-submissions-report.csv";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // ───────────── الحركة ─────────────
  function setupScrollAnimations() {
    const items = document.querySelectorAll(".info-card, .dashboard-panel, .stats > div, .main-footer");
    items.forEach((item) => item.classList.add("reveal-on-scroll"));
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      items.forEach((item) => item.classList.add("is-visible"));
      return;
    }
    // threshold صفر: القسم الطويل جدًا (جدول كبير) لا يبلغ أبدًا نسبة ظهور أعلى.
    const observer = new IntersectionObserver((entries) => {
      entries.filter((entry) => entry.isIntersecting).forEach((entry) => {
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    }, { threshold: 0, rootMargin: "0px 0px -30px 0px" });
    items.forEach((item) => observer.observe(item));
  }

  // ───────────── ربط الأحداث ─────────────
  const on = (id, type, handler) => $opt(id)?.addEventListener(type, handler);

  function handleQuickLogin(event, audience) {
    event.preventDefault();
    const prefix = audience === "coordinator" ? "staff" : "student";
    const emailInput = $(`${prefix}LoginEmail`);
    const email = emailInput.value.trim();
    const password = $(`${prefix}LoginPassword`).value;
    setMessage(`${prefix}LoginMsg`, "");
    if (!email || !emailInput.checkValidity() || !password) {
      setMessage(`${prefix}LoginMsg`, "اكتب البريد الإلكتروني وكلمة المرور.", true);
      return;
    }
    state.audience = audience;
    state.mode = "login";
    runWithButton(`${prefix}LoginBtn`, `${prefix}LoginMsg`, () => login(email, password));
  }

  if (PAGE === "home") {
    on("studentLoginForm", "submit", (event) => handleQuickLogin(event, "student"));
    on("staffLoginForm", "submit", (event) => handleQuickLogin(event, "coordinator"));
    on("goRegister", "click", () => { openPortal("student"); setAuthMode("register"); });
    on("goForgot", "click", () => {
      const typed = $("studentLoginEmail").value.trim();
      openPortal("student");
      if (typed) $("email").value = typed;
      setMessage("authMessage", "اكتب بريدك الإلكتروني ثم اضغط «نسيت كلمة المرور؟».");
    });
    on("goDashboard", "click", () => {
      if (state.user && state.role === "coordinator") openPortal("coordinator");
      else $("staffLoginEmail").focus();
    });
    on("closeAuth", "click", () => { abandonRecovery(); hide("authSection"); });
    on("loginTab", "click", () => setAuthMode("login"));
    on("registerTab", "click", () => setAuthMode("register"));
    on("authForm", "submit", handleCredentials);
    on("verifyForm", "submit", handleVerify);
    on("backToLogin", "click", () => setAuthMode("login"));
    on("forgotPassword", "click", handleForgotPassword);
    on("resetForm", "submit", handleReset);
    on("cancelReset", "click", () => { abandonRecovery(); setAuthMode("login"); });
    bindResend("resendCode", "verifyMessage", verifyCooldown,
      () => client.auth.resend({ type: "signup", email: state.pendingEmail }));
    bindResend("resendReset", "resetMessage", resetCooldown,
      () => client.auth.resetPasswordForEmail(state.pendingEmail));
    bindPasswordToggle("showPassword", "password");
    bindPasswordToggle("showNewPassword", "newPassword");
    document.querySelectorAll("[data-toggle-password]").forEach((button) => button.addEventListener("click", () => {
      const input = $(button.dataset.togglePassword);
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      button.setAttribute("aria-pressed", String(reveal));
      button.setAttribute("aria-label", reveal ? "إخفاء كلمة المرور" : "إظهار كلمة المرور");
      button.classList.toggle("is-on", reveal);
      input.focus();
    }));
  }

  if (PAGE === "student") {
    on("studentLogout", "click", logout);
    on("uploadForm", "submit", handleUpload);
  }

  if (PAGE === "staff") {
    on("staffLogout", "click", logout);
    on("deadlineForm", "submit", handleDeadline);
    on("submissionSearch", "input", renderRows);
    on("statusFilter", "change", renderRows);
    on("refreshSubmissions", "click", loadCoordinatorDashboard);
    on("allSubmissions", "click", handleTableClick);
    on("exportCsv", "click", exportCsv);
    on("printReport", "click", () => window.print());
    on("noteForm", "submit", submitNote);
    on("noteInput", "input", updateNoteCounter);
    on("noteCancel", "click", closeNoteDialog);
    on("noteOverlay", "click", (event) => { if (event.target === $("noteOverlay") && !noteBusy) closeNoteDialog(); });
    document.querySelectorAll("[data-note-chip]").forEach((chip) => chip.addEventListener("click", () => {
      const input = $("noteInput");
      const text = chip.dataset.noteChip;
      input.value = (input.value.trim() ? input.value.trim() + "\n" : "") + text;
      input.value = input.value.slice(0, NOTE_MAX);
      updateNoteCounter();
      input.focus();
    }));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !$("noteOverlay").classList.contains("hidden") && !noteBusy) closeNoteDialog();
    });
  }

  on("resultClose", "click", closeResultDialog);
  on("resultOverlay", "click", (event) => {
    if (event.target === $("resultOverlay")) closeResultDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && $opt("resultOverlay") && !$("resultOverlay").classList.contains("hidden")) closeResultDialog();
  });

  setupScrollAnimations();

  // الصفحة الرئيسية: لو فيه جلسة مفتوحة نحوّل لصفحة الحساب. صفحات الحساب: لازم جلسة بالدور المناسب.
  if (PAGE === "home") {
    showFlash();
    if (client) loadSession().catch((error) => showResultDialog("error", "تعذر تحميل بيانات الحساب", translateError(error)));
  } else {
    const role = PAGE === "staff" ? "coordinator" : "student";
    try { requireClient(); } catch (error) { showResultDialog("error", "تعذر الاتصال بالخادم", translateError(error)); }
    if (client) {
      loadSession(role)
        .then((ok) => { if (ok) showFlash(); else if (!state.user) navigate(HOME_URL); })
        .catch((error) => showResultDialog("error", "تعذر تحميل بيانات الحساب", translateError(error)));
    }
  }
})();
