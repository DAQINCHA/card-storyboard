import { apiRequest } from './api.js';
import { createDialog } from './auth.js';

const ROLE_LABELS = Object.freeze({ owner: '所有者', editor: '可编辑', viewer: '仅查看' });
const makeEl = (tag, className = '', text = '') => Object.assign(document.createElement(tag), {
    ...(className ? { className } : {}),
    ...(text ? { textContent: text } : {})
});
const makeBtn = (text, onClick, className = 'secondary-btn compact-btn') => {
    const btn = Object.assign(makeEl('button', className, text), { type: 'button' });
    btn.addEventListener('click', onClick);
    return btn;
};
const makeRow = (title, subtitle, ...actions) => {
    const row = makeEl('div', 'member-row');
    row.innerHTML = '<div><strong></strong><small></small></div><div class="row-actions"></div>';
    row.querySelector('strong').textContent = title;
    row.querySelector('small').textContent = subtitle;
    row.querySelector('.row-actions').append(...actions.filter(Boolean));
    return row;
};

async function copyText(text) {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
    const input = Object.assign(makeEl('textarea'), { value: text });
    input.setAttribute('readonly', '');
    Object.assign(input.style, { position: 'fixed', opacity: '0' });
    document.body.appendChild(input);
    input.select();
    try { if (!document.execCommand('copy')) throw new Error('复制失败，请手动复制链接'); } finally { input.remove(); }
}

export async function openSharingDialog(project) {
    const { backdrop, body, close } = createDialog('成员与分享', { className: 'share-dialog', resetRouteOnClose: false });
    body.innerHTML = '<section><h3>项目成员</h3><form class="member-form inline-form"><div class="member-picker"><div class="member-picker-input-wrap"><input type="text" name="username" class="member-picker-input" placeholder="点击选择用户名，支持搜索与多选" autocomplete="off" aria-expanded="false" aria-haspopup="listbox"><span class="member-picker-caret" aria-hidden="true"></span></div><div class="member-picker-dropdown" role="listbox" aria-multiselectable="true" hidden></div></div><select name="role"><option value="editor">可编辑</option><option value="viewer">仅查看</option></select><button class="primary-btn" type="submit">添加或更新</button></form><div class="member-selected-tags" hidden></div><div class="member-list"></div></section><div class="dialog-divider"></div><section><h3>匿名只读链接</h3><form class="link-form inline-form"><input name="label" placeholder="链接备注"><select name="days"><option value="1">1 天</option><option value="7" selected>7 天</option><option value="30">30 天</option><option value="90">90 天</option><option value="never">永不过期</option></select><button class="primary-btn" type="submit">创建链接</button></form><p class="new-link-output"></p><div class="link-list"></div></section><div class="dialog-divider"></div><section><h3>转移所有权</h3><form class="transfer-form inline-form"><input name="username" placeholder="新所有者用户名" required><input name="password" type="password" placeholder="当前密码" required><button class="danger-btn" type="submit">转移</button></form></section><p class="form-message" aria-live="polite"></p>';

    const [message, memberForm, picker, pickerInput, pickerDropdown, selectedTags] =
        ['.form-message', '.member-form', '.member-picker', '.member-picker-input', '.member-picker-dropdown', '.member-selected-tags'].map((s) => body.querySelector(s));
    const memberSubmit = memberForm.querySelector('button[type="submit"]');
    const selectedUsernames = new Set();
    let candidates = [];
    const toggleDropdown = (open) => { pickerDropdown.hidden = !open; pickerInput.setAttribute('aria-expanded', String(open)); };

    const renderSelectedTags = () => {
        selectedTags.hidden = selectedUsernames.size === 0;
        selectedTags.replaceChildren(...[...selectedUsernames].map((username) => {
            const tag = makeEl('span', 'member-tag');
            const remove = makeBtn('×', () => { selectedUsernames.delete(username); renderSelectedTags(); renderDropdown(pickerInput.value); }, '');
            remove.setAttribute('aria-label', `移除 ${username}`);
            tag.append(makeEl('span', '', username), remove);
            return tag;
        }));
        pickerInput.placeholder = selectedUsernames.size > 0 ? `已选 ${selectedUsernames.size} 人，可继续点击选择或搜索` : '点击选择用户名，支持搜索与多选';
        memberSubmit.textContent = selectedUsernames.size > 0 ? `添加或更新 (${selectedUsernames.size})` : '添加或更新';
    };
    const renderDropdown = (query = '') => {
        const keyword = query.trim().toLowerCase();
        const filtered = candidates.filter((c) => !keyword || c.username.toLowerCase().includes(keyword) || String(c.displayName || '').toLowerCase().includes(keyword));
        if (!candidates.length || !filtered.length) {
            pickerDropdown.replaceChildren(makeEl('div', 'member-picker-empty', candidates.length ? '未找到匹配的用户名' : '暂无可添加的其他用户'));
            return;
        }
        pickerDropdown.replaceChildren(...filtered.map((c) => {
            const option = makeEl('label', 'member-option');
            const checkbox = Object.assign(makeEl('input'), { type: 'checkbox', value: c.username, checked: selectedUsernames.has(c.username) });
            checkbox.addEventListener('change', () => { checkbox.checked ? selectedUsernames.add(c.username) : selectedUsernames.delete(c.username); renderSelectedTags(); });
            const text = makeEl('span', 'member-option-text');
            text.appendChild(makeEl('strong', '', c.username));
            if (c.displayName && c.displayName !== c.username) text.appendChild(makeEl('small', '', c.displayName));
            option.append(checkbox, text, ...(c.role ? [makeEl('span', 'member-option-role', `当前：${ROLE_LABELS[c.role] || c.role}`)] : []));
            return option;
        }));
    };
    const loadCandidates = async () => {
        candidates = await apiRequest(`/api/projects/${project.id}/member-candidates`);
        const valid = new Set(candidates.map((c) => c.username));
        [...selectedUsernames].forEach((u) => { if (!valid.has(u)) selectedUsernames.delete(u); });
        renderSelectedTags();
        renderDropdown(pickerInput.value);
    };
    const renderMembers = async () => {
        const members = await apiRequest(`/api/projects/${project.id}/members`);
        body.querySelector('.member-list').replaceChildren(...members.map((m) => makeRow(
            m.displayName || m.username, `${m.username} · ${ROLE_LABELS[m.role] || m.role}`,
            m.role !== 'owner' && makeBtn('移除', async () => {
                try { await apiRequest(`/api/projects/${project.id}/members/${m.id}`, { method: 'DELETE' }); await renderMembers(); await loadCandidates(); }
                catch (error) { message.textContent = error.message; }
            })
        )));
    };
    const renderLinks = async () => {
        const links = await apiRequest(`/api/projects/${project.id}/share-links`);
        body.querySelector('.link-list').replaceChildren(...links.map((link) => {
            const state = link.revokedAt ? '已撤销' : (link.expiresAt && link.expiresAt <= Date.now() ? '已过期' : '有效');
            return makeRow(
                link.label || `链接 #${link.displayNumber}`,
                `${state} · ${link.expiresAt ? new Date(link.expiresAt).toLocaleString() : '永不过期'}`,
                makeBtn('复制', async () => {
                    try { await copyText(`${window.location.origin}/share/${link.token}`); message.textContent = `链接 #${link.displayNumber} 已复制`; }
                    catch (error) { message.textContent = error.message; }
                }),
                !link.revokedAt && makeBtn('撤销', async () => {
                    try { await apiRequest(`/api/projects/${project.id}/share-links/${link.id}`, { method: 'DELETE' }); await renderLinks(); }
                    catch (error) { message.textContent = error.message; }
                })
            );
        }));
    };

    let suppressFocusOpen = false;
    const openAndRender = () => { toggleDropdown(true); renderDropdown(pickerInput.value); };
    pickerInput.addEventListener('focus', () => { if (!suppressFocusOpen) openAndRender(); });
    ['click', 'input'].forEach((ev) => pickerInput.addEventListener(ev, openAndRender));
    backdrop.addEventListener('click', (event) => { if (!picker.contains(event.target)) toggleDropdown(false); });
    backdrop.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || pickerDropdown.hidden) return;
        event.preventDefault();
        event.stopPropagation();
        toggleDropdown(false);
        suppressFocusOpen = true; pickerInput.focus(); suppressFocusOpen = false;
    });

    memberForm.addEventListener('submit', async (event) => {
        event.preventDefault();
        let usernames = [...selectedUsernames];
        if (!usernames.length) {
            const matched = candidates.find((c) => c.username.toLowerCase() === pickerInput.value.trim().toLowerCase());
            if (matched) usernames = [matched.username];
        }
        if (!usernames.length) { message.textContent = '请先从下拉列表中勾选至少一个用户'; openAndRender(); return; }
        memberSubmit.disabled = true;
        try {
            await apiRequest(`/api/projects/${project.id}/members`, { method: 'POST', body: JSON.stringify({ usernames, role: memberForm.elements.role.value }) });
            selectedUsernames.clear(); pickerInput.value = ''; renderSelectedTags(); toggleDropdown(false);
            await renderMembers(); await loadCandidates();
            message.textContent = `已更新 ${usernames.length} 名成员`;
        } catch (error) { message.textContent = error.message; } finally { memberSubmit.disabled = false; }
    });
    body.querySelector('.link-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget, days = form.elements.days.value;
        const expiresAt = days === 'never' ? null : Date.now() + Number(days) * 86400000;
        try {
            const link = await apiRequest(`/api/projects/${project.id}/share-links`, { method: 'POST', body: JSON.stringify({ label: form.elements.label.value, expiresAt }) });
            body.querySelector('.new-link-output').textContent = '链接已创建，可随时从下方列表复制。';
            await copyText(`${window.location.origin}/share/${link.token}`).catch(() => {});
            await renderLinks();
        } catch (error) { message.textContent = error.message; }
    });
    body.querySelector('.transfer-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        if (!window.confirm('确认转移所有权？转移后你将变为可编辑成员。')) return;
        try {
            await apiRequest(`/api/projects/${project.id}/transfer`, { method: 'POST', body: JSON.stringify({ username: form.elements.username.value, password: form.elements.password.value }) });
            close(); window.location.reload();
        } catch (error) { message.textContent = error.message; }
    });

    try { await Promise.all([renderMembers(), renderLinks(), loadCandidates()]); } catch (error) { message.textContent = error.message; }
}
