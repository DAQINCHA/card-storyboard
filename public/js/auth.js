import { ApiError, apiRequest, setCsrfToken } from './api.js';

let currentAuth = null;

const AVATAR_TONES = 6;
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const REG_ERRORS = {
    account_unavailable: '这个用户名已被使用，请换一个。', invalid_username: '用户名格式不正确。',
    invalid_display_name: '请输入 1–80 个字符的显示名称。', invalid_password: '密码需包含 12–128 个字符。',
    registration_rate_limited: '注册尝试过多，请稍后再试。', registration_disabled: '当前已关闭自助注册。'
};
const $ = (id) => document.getElementById(id);
const sendJson = (url, data, method = 'POST') => apiRequest(url, { method, body: JSON.stringify(data) });
const makeEl = (tag, className = '', text = '') => Object.assign(document.createElement(tag), className && { className }, text && { textContent: text });
const makeBtn = (label, className, onClick) => {
    const btn = Object.assign(makeEl('button', className, label), { type: 'button' });
    btn.addEventListener('click', onClick);
    return btn;
};
const setAppViewsHidden = (hidden) => ['home-view', 'editor-view'].forEach((id) => $(id)?.classList.toggle('hidden', hidden));
const onSubmit = (form, fn) => form.addEventListener('submit', (e) => { e.preventDefault(); fn(form.elements); });

function hashAvatarTone(source) {
    let hash = 0;
    for (const char of Array.from(String(source || ''))) hash = (hash * 31 + (char.codePointAt(0) || 0)) % AVATAR_TONES;
    return Math.abs(hash);
}

export function getAvatarInitial(name, username) {
    const initial = Array.from(String(name || username || '?').trim() || '?')[0] || '?';
    return /^[a-z]$/i.test(initial) ? initial.toUpperCase() : initial;
}

export function createAvatarElement({ name = '', username = '', avatarUrl = '', className = '' } = {}) {
    const avatar = makeEl('span', `user-avatar${className ? ` ${className}` : ''}`);
    avatar.setAttribute('aria-hidden', 'true');
    avatar.dataset.avatarTone = String(hashAvatarTone(username || name));
    avatar.appendChild(makeEl('span', 'user-avatar-initial', getAvatarInitial(name, username)));
    if (avatarUrl) {
        const image = Object.assign(makeEl('img'), { src: avatarUrl, alt: '' });
        image.addEventListener('error', () => image.remove());
        avatar.appendChild(image);
    }
    return avatar;
}

const loadAsset = (target, errorMsg, start) => new Promise((resolve, reject) => {
    target.onerror = () => reject(new Error(errorMsg));
    start(target, resolve);
});
const estimateDataUrlBytes = (dataUrl) => Math.floor(((String(dataUrl).split(',', 2)[1] || '').length * 3) / 4);

export async function prepareAvatarDataUrl(file) {
    if (!file || typeof file.type !== 'string' || !file.type.startsWith('image/')) throw new Error('请选择 JPG / PNG / WebP / GIF 图片文件。');
    if (file.size > 20 * 1024 * 1024) throw new Error('原始图片不能超过 20MB，请换一张更小的图片。');
    if (file.type === 'image/gif') {
        const gifMsg = 'GIF 动图不能超过 2MB，请先压缩或换一张更小的图片。';
        if (file.size > MAX_AVATAR_BYTES) throw new Error(gifMsg);
        const dataUrl = await loadAsset(new FileReader(), '读取图片失败，请重试。', (r, res) => { r.onload = () => res(String(r.result || '')); r.readAsDataURL(file); });
        if (estimateDataUrlBytes(dataUrl) > MAX_AVATAR_BYTES) throw new Error(gifMsg);
        return dataUrl;
    }
    const objectUrl = URL.createObjectURL(file);
    try {
        const image = await loadAsset(new Image(), '无法解析这张图片，请换一张。', (img, res) => { img.onload = () => res(img); img.src = objectUrl; });
        const w = image.naturalWidth || image.width, h = image.naturalHeight || image.height, side = Math.min(w, h);
        if (!side) throw new Error('无法解析这张图片，请换一张。');
        const canvas = Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
        const context = canvas.getContext('2d');
        if (!context) throw new Error('当前浏览器无法处理图片，请换一个浏览器再试。');
        context.drawImage(image, (w - side) / 2, (h - side) / 2, side, side, 0, 0, 256, 256);
        let dataUrl = canvas.toDataURL('image/webp', 0.88);
        if (!dataUrl.startsWith('data:image/webp')) dataUrl = canvas.toDataURL('image/jpeg', 0.88);
        if (estimateDataUrlBytes(dataUrl) > MAX_AVATAR_BYTES) throw new Error('处理后的图片仍然超过 2MB，请换一张更小的图片。');
        return dataUrl;
    } finally { URL.revokeObjectURL(objectUrl); }
}

async function showLogin(message = '') {
    const [authView, loginForm, regForm, loginError, regError, title, description, switcher, showRegBtn, showLoginBtn] =
        ['auth-view', 'login-form', 'registration-form', 'login-error', 'registration-error', 'auth-title', 'auth-description', 'auth-switch', 'show-registration-btn', 'show-login-btn'].map($);
    authView.classList.remove('hidden');
    setAppViewsHidden(true);
    loginError.textContent = message;

    let registrationEnabled = false;
    try { registrationEnabled = Boolean((await apiRequest('/api/auth/config')).registrationEnabled); } catch { /* keep login available */ }
    switcher.classList.toggle('hidden', !registrationEnabled);

    return new Promise((resolve) => {
        const setMode = (mode) => {
            const reg = mode === 'registration' && registrationEnabled;
            loginForm.classList.toggle('hidden', reg); regForm.classList.toggle('hidden', !reg);
            showRegBtn.classList.toggle('hidden', reg); showLoginBtn.classList.toggle('hidden', !reg);
            switcher.querySelector('span').textContent = reg ? '已经有账户？' : '还没有账户？';
            title.textContent = reg ? '创建卡片分镜账户' : '登录卡片分镜';
            description.textContent = reg ? '创建一个普通账户，开始整理自己的分镜本。' : '登录已有账户，继续整理你的分镜本。';
            if (reg) loginError.textContent = '';
            regError.textContent = '';
            window.setTimeout(() => (reg ? regForm : loginForm).elements.username.focus(), 0);
        };
        const completeAuth = (payload) => {
            setCsrfToken(payload.csrfToken);
            authView.classList.add('hidden');
            handlers.forEach(([el, ev, fn]) => el.removeEventListener(ev, fn));
            if (window.location.pathname === '/login') {
                const next = new URLSearchParams(window.location.search).get('next');
                window.history.replaceState(null, '', next && next.startsWith('/') && !next.startsWith('//') ? next : '/');
            }
            resolve({ mode: 'authenticated', ...payload });
        };
        const runAuthSubmit = async (form, errorEl, url, bodyObj, onErr) => {
            errorEl.textContent = '';
            const btn = form.querySelector('button[type="submit"]');
            btn.disabled = true;
            try { completeAuth(await sendJson(url, bodyObj)); } catch (e) { onErr(e); } finally { btn.disabled = false; }
        };
        const submitLogin = (event) => {
            event.preventDefault();
            runAuthSubmit(loginForm, loginError, '/api/auth/login', { username: loginForm.elements.username.value, password: loginForm.elements.password.value }, (requestError) => {
                loginError.textContent = requestError.status === 429 ? '登录尝试过多，请稍后再试。'
                    : requestError.status === 403 ? '请求被服务器拒绝（来源不被允许），请联系管理员。' : '用户名或密码错误。';
            });
        };
        const submitRegistration = (event) => {
            event.preventDefault();
            if (regForm.elements.password.value !== regForm.elements.confirmPassword.value) { regError.textContent = '两次输入的密码不一致。'; return; }
            runAuthSubmit(regForm, regError, '/api/auth/register', { username: regForm.elements.username.value, displayName: regForm.elements.displayName.value, password: regForm.elements.password.value }, (err) => {
                regError.textContent = REG_ERRORS[err.code] || '账户创建失败，请稍后再试。';
                if (err.code === 'registration_disabled') {
                    registrationEnabled = false; switcher.classList.add('hidden'); setMode('login');
                    loginError.textContent = REG_ERRORS.registration_disabled;
                }
            });
        };
        const showRegistration = () => setMode('registration');
        const onShowLogin = () => setMode('login');
        const handlers = [[loginForm, 'submit', submitLogin], [regForm, 'submit', submitRegistration], [showRegBtn, 'click', showRegistration], [showLoginBtn, 'click', onShowLogin]];
        handlers.forEach(([el, ev, fn]) => el.addEventListener(ev, fn));
        setMode('login');
    });
}

export function createDialog(title, { className = '', dismissible = true, resetRouteOnClose = false } = {}) {
    const backdrop = makeEl('div', 'app-dialog-backdrop');
    const dialog = makeEl('section', `app-dialog${className ? ` ${className}` : ''}`);
    dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-modal', 'true');
    dialog.innerHTML = '<header><h2></h2><button type="button" class="dialog-close" aria-label="关闭">×</button></header><div class="dialog-body"></div>';
    dialog.querySelector('h2').textContent = title;
    backdrop.appendChild(dialog); document.body.appendChild(backdrop);

    const onKeyDown = (event) => {
        if (event.defaultPrevented || event.key !== 'Escape') return;
        const dialogs = document.querySelectorAll('.app-dialog-backdrop');
        if (dialogs[dialogs.length - 1] !== backdrop) return;
        event.preventDefault();
        close();
    };
    const close = () => {
        document.removeEventListener('keydown', onKeyDown);
        backdrop.remove();
        if (resetRouteOnClose && (window.location.pathname === '/account' || window.location.pathname === '/admin/accounts')) {
            window.history.replaceState(null, '', '/');
        }
    };
    const closeButton = dialog.querySelector('.dialog-close');
    closeButton.classList.toggle('hidden', !dismissible);
    closeButton.addEventListener('click', close);
    backdrop.addEventListener('click', (event) => { if (dismissible && event.target === backdrop) close(); });
    if (dismissible) document.addEventListener('keydown', onKeyDown);
    return { backdrop, dialog, body: dialog.querySelector('.dialog-body'), close };
}

function openEditUserDialog(user, onSaved) {
    const { body, close } = createDialog('编辑账户资料', { resetRouteOnClose: false });
    body.innerHTML = '<form class="stack-form"><label>用户名<input name="username" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,31}" autocomplete="off" required></label><label>显示名称<input name="displayName" maxlength="80"></label><p class="dialog-note">用户名会统一保存为小写。更改用户名后，此账户的所有现有会话会立即退出。</p><button class="primary-btn" type="submit">保存资料</button><p class="form-message" aria-live="polite"></p></form>';
    const form = body.querySelector('form');
    form.elements.username.value = user.username;
    form.elements.displayName.value = user.displayName || '';
    onSubmit(form, async (els) => {
        const message = form.querySelector('.form-message'), submitButton = form.querySelector('button[type="submit"]');
        const normalized = els.username.value.trim().toLowerCase();
        if (normalized !== user.username && !window.confirm(`确认将用户名 ${user.username} 改为 ${normalized}？该账户当前登录会立即失效。`)) return;
        submitButton.disabled = true; message.textContent = '';
        try { await sendJson(`/api/admin/users/${user.id}`, { username: els.username.value, displayName: els.displayName.value }, 'PATCH'); }
        catch (error) { message.textContent = error.message; submitButton.disabled = false; return; }
        close();
        try { await onSaved(); } catch (error) { window.alert(error.message); }
    });
    window.setTimeout(() => form.elements.username.focus(), 0);
}

async function openAccountDialog() {
    const required = Boolean(currentAuth?.user?.mustChangePassword);
    const { body, close } = createDialog(required ? '首次登录必须修改密码' : '账户与密码', { dismissible: !required, resetRouteOnClose: true });
    body.innerHTML = '<p class="dialog-note">当前账户：<strong class="account-current-name"></strong><span class="connection-mode hidden"> · 局域网 HTTP 模式</span></p><section class="account-avatar-section"><div class="account-avatar-preview"></div><div class="account-avatar-meta"><strong class="account-avatar-name"></strong><small class="account-avatar-username"></small><div class="account-avatar-actions"><button type="button" class="secondary-btn compact-btn avatar-upload-btn">上传头像</button><button type="button" class="secondary-btn compact-btn avatar-remove-btn">移除头像</button></div><input type="file" class="avatar-file-input hidden" accept="image/png,image/jpeg,image/webp,image/gif"></div></section><p class="avatar-hint">支持 JPG / PNG / WebP / GIF，未上传时默认以首字作为头像。</p><p class="avatar-message" aria-live="polite"></p><div class="dialog-divider"></div><form class="stack-form"><label>当前密码<input name="currentPassword" type="password" autocomplete="current-password" required></label><label>新密码<input name="newPassword" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label><button class="primary-btn" type="submit">修改密码并退出其他会话</button><p class="form-message" aria-live="polite"></p></form>';
    const q = (s) => body.querySelector(s);
    q('.account-current-name').textContent = currentAuth.user.displayName || currentAuth.user.username;
    q('.connection-mode')?.classList.toggle('hidden', !currentAuth.insecureHttp);
    const [uploadBtn, removeBtn, fileInput, avatarMessage] = ['.avatar-upload-btn', '.avatar-remove-btn', '.avatar-file-input', '.avatar-message'].map(q);

    const renderAvatar = () => {
        const u = currentAuth.user;
        q('.account-avatar-preview').replaceChildren(createAvatarElement({ name: u.displayName, username: u.username, avatarUrl: u.avatarUrl || '' }));
        q('.account-avatar-name').textContent = u.displayName || u.username;
        q('.account-avatar-username').textContent = `@${u.username}`;
        removeBtn.classList.toggle('hidden', !u.avatarUrl);
    };
    const runAvatarAction = async (pendingText, successText, errorFallback, action) => {
        delete avatarMessage.dataset.state; avatarMessage.textContent = pendingText;
        uploadBtn.disabled = removeBtn.disabled = true;
        try {
            currentAuth.user.avatarUrl = (await action())?.avatarUrl || '';
            renderAvatar(); renderHeaderAccountAvatar(currentAuth);
            window.dispatchEvent(new CustomEvent('storyboard-avatar-updated', { detail: { userId: currentAuth.user.id, avatarUrl: currentAuth.user.avatarUrl } }));
            avatarMessage.textContent = successText;
        } catch (error) { avatarMessage.dataset.state = 'error'; avatarMessage.textContent = error.message || errorFallback; }
        finally { uploadBtn.disabled = removeBtn.disabled = false; }
    };

    uploadBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
        const file = fileInput.files?.[0]; fileInput.value = '';
        if (file) runAvatarAction('正在处理图片…', '头像已更新。', '头像上传失败，请稍后再试。', async () => sendJson('/api/auth/avatar', { imageDataUrl: await prepareAvatarDataUrl(file) }, 'PUT'));
    });
    removeBtn.addEventListener('click', () => runAvatarAction('正在移除头像…', '头像已移除。', '移除头像失败，请稍后再试。', () => apiRequest('/api/auth/avatar', { method: 'DELETE' })));
    renderAvatar();

    const form = q('form');
    onSubmit(form, async (els) => {
        try { await sendJson('/api/auth/change-password', { currentPassword: els.currentPassword.value, newPassword: els.newPassword.value }); close(); window.location.assign('/login'); }
        catch (error) { form.querySelector('.form-message').textContent = error.message; }
    });
}

async function openAdminDialog() {
    const { body } = createDialog('账户管理', { resetRouteOnClose: true });
    body.innerHTML = '<form class="stack-form admin-create-form"><h3>创建账户</h3><label>用户名<input name="username" pattern="[a-z0-9][a-z0-9._-]{2,31}" required></label><label>显示名称<input name="displayName" maxlength="80"></label><p class="dialog-note">临时密码固定为 <strong>123456</strong>，用户首次登录时必须修改。</p><button class="primary-btn" type="submit">创建账户</button><p class="form-message" aria-live="polite"></p></form><div class="dialog-divider"></div><div class="admin-user-list"></div>';
    const list = body.querySelector('.admin-user-list'), form = body.querySelector('.admin-create-form');
    const confirmAction = async (msg, req, onOk) => { if (window.confirm(msg)) try { await req(); await onOk(); } catch (error) { alert(error.message); } };
    const render = async () => {
        const users = await apiRequest('/api/admin/users');
        list.innerHTML = '<h3>现有账户</h3>';
        users.filter((user) => !user.isAdmin).forEach((user) => {
            const row = makeEl('div', 'admin-user-row');
            row.innerHTML = '<div><strong></strong><small></small></div><div class="row-actions"></div>';
            row.querySelector('strong').textContent = user.displayName || user.username;
            row.querySelector('small').textContent = `${user.username} · ${user.isActive ? '启用' : '停用'} · 拥有 ${user.ownedProjects} 个项目`;
            const actions = row.querySelector('.row-actions');
            actions.append(makeBtn('重制密码', 'secondary-btn compact-btn', () => confirmAction(
                `确认将 ${user.username} 的临时密码重置为 123456？`, () => sendJson(`/api/admin/users/${user.id}/reset-password`, {}),
                () => alert('临时密码已重置为 123456，用户下次登录必须改密。')
            )));
            if (user.id !== currentAuth.user.id) {
                actions.prepend(makeBtn('编辑资料', 'secondary-btn compact-btn', () => openEditUserDialog(user, render)));
                const projectMsg = user.ownedProjects > 0 ? `其拥有的 ${user.ownedProjects} 个项目将全部移交给 admin。` : '该账户没有拥有的项目。';
                actions.appendChild(makeBtn('删除', 'danger-btn compact-btn', () => confirmAction(
                    `确认永久删除账户 ${user.displayName || user.username}（${user.username}）？\n\n${projectMsg}\n账户及其登录权限将被删除，此操作无法撤销。`,
                    () => apiRequest(`/api/admin/users/${user.id}`, { method: 'DELETE' }), render
                )));
            }
            list.appendChild(row);
        });
    };
    onSubmit(form, async (els) => {
        const message = form.querySelector('.form-message');
        try { await sendJson('/api/admin/users', { username: els.username.value, displayName: els.displayName.value }); form.reset(); message.textContent = '账户已创建，临时密码为 123456。'; await render(); }
        catch (error) { message.textContent = error.message; }
    });
    try { await render(); } catch (error) { list.textContent = error.message; }
}

function renderHeaderAccountAvatar(auth = currentAuth) {
    const accountName = $('account-name'), user = auth?.user, parent = accountName?.parentElement;
    if (!parent || !user) return;
    const chip = parent.querySelector('.account-user-chip') || parent.insertBefore(makeEl('span', 'account-user-chip'), accountName);
    chip.replaceChildren(createAvatarElement({ name: user.displayName, username: user.username, avatarUrl: user.avatarUrl || '', className: 'account-header-avatar' }));
}

function configureAccountControls(auth) {
    currentAuth = auth;
    if ($('account-name')) $('account-name').textContent = auth.user.displayName || auth.user.username;
    renderHeaderAccountAvatar(auth);
    const openRoute = (el, path, fn) => el?.addEventListener('click', () => { window.history.pushState(null, '', path); fn(); });
    openRoute($('account-btn'), '/account', openAccountDialog);
    const adminButton = $('admin-accounts-btn');
    adminButton?.classList.toggle('hidden', !auth.user.isAdmin);
    openRoute(adminButton, '/admin/accounts', openAdminDialog);
    $('logout-btn')?.addEventListener('click', async () => {
        if (typeof window.storyboardPrepareForExit === 'function' && !(await window.storyboardPrepareForExit())) return;
        window.dispatchEvent(new CustomEvent('storyboard-before-logout'));
        await new Promise((resolve) => window.setTimeout(resolve, 80));
        try { await apiRequest('/api/auth/logout', { method: 'POST' }); } catch { /* session may already be gone */ }
        setCsrfToken(''); window.location.assign('/login');
    });
    if (window.location.pathname === '/account') window.setTimeout(openAccountDialog, 0);
    if (window.location.pathname === '/admin/accounts' && auth.user.isAdmin) window.setTimeout(openAdminDialog, 0);
}

export async function bootstrapAccess() {
    const authView = $('auth-view');
    if (/^\/share\/[A-Za-z0-9_-]+\/?$/.test(window.location.pathname)) {
        try {
            const project = await apiRequest('/api/share/project');
            authView?.classList.add('hidden');
            return { mode: 'share', project };
        } catch {
            authView.classList.remove('hidden'); setAppViewsHidden(true);
            authView.innerHTML = '<section class="auth-card"><h1>分享链接不可用</h1><p>链接可能已过期或被撤销。</p></section>';
            return null;
        }
    }
    let auth;
    try {
        const session = await apiRequest('/api/auth/session');
        setCsrfToken(session.csrfToken); authView?.classList.add('hidden');
        auth = { mode: 'authenticated', ...session };
    } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 401) throw error;
        auth = await showLogin();
    }
    configureAccountControls(auth);
    if (auth.user.mustChangePassword) { setAppViewsHidden(true); window.setTimeout(openAccountDialog, 0); return null; }
    return auth;
}

if (typeof window !== 'undefined') {
    window.addEventListener('storyboard-session-expired', () => {
        if (window.location.pathname.startsWith('/share/') || window.location.pathname === '/login') return;
        window.location.assign(`/login?next=${encodeURIComponent(`${window.location.pathname}${window.location.search}`)}`);
    });
}
