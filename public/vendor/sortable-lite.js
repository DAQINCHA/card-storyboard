(function (global) {
    class SortableLite {
        constructor(container, options = {}) {
            this.container = container;
            this.options = { ...options };
            this.dragged = null;
            this.onDragStart = this.onDragStart.bind(this);
            this.onDragOver = this.onDragOver.bind(this);
            this.onDragEnd = this.onDragEnd.bind(this);
            this.onPointerDown = (e) => { this.pointerTarget = e.target; };
            this.observer = new MutationObserver((mutations) => {
                const draggable = !this.options.disabled;
                for (const m of mutations) {
                    for (const node of m.addedNodes) { if (this.matches(node)) node.draggable = draggable; }
                }
            });
            this.observer.observe(container, { childList: true });
            container.addEventListener('dragstart', this.onDragStart);
            container.addEventListener('pointerdown', this.onPointerDown);
            container.addEventListener('dragover', this.onDragOver);
            container.addEventListener('dragend', this.onDragEnd);
            this.refresh();
        }
        matches(item) { return item instanceof Element && item.matches(this.options.draggable || '*'); }
        refresh() {
            const draggable = !this.options.disabled;
            for (const item of this.container.children) { if (this.matches(item)) item.draggable = draggable; }
        }
        option(name, value) {
            if (value === undefined) return this.options[name];
            this.options[name] = value;
            this.refresh();
        }
        onDragStart(event) {
            if (this.options.disabled) return event.preventDefault();
            const item = event.target.closest(this.options.draggable || '*');
            if (!item || item.parentElement !== this.container) return;
            if (this.options.handle && !this.pointerTarget?.closest(this.options.handle)) return event.preventDefault();
            this.dragged = item;
            this.oldIndex = Array.prototype.indexOf.call(this.container.children, item);
            item.classList.add(this.options.chosenClass || 'sortable-chosen', this.options.dragClass || 'sortable-drag');
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', 'move');
            this.options.onStart?.({ item, oldIndex: this.oldIndex });
        }
        onDragOver(event) {
            if (!this.dragged) return;
            event.preventDefault();
            const target = event.target.closest(this.options.draggable || '*');
            if (!target || target === this.dragged || target.parentElement !== this.container) return;
            const rect = target.getBoundingClientRect();
            const dragRect = this.dragged.getBoundingClientRect();
            const sameRow = Math.abs(rect.top - dragRect.top) < rect.height * 0.5;
            const before = sameRow ? event.clientX < rect.left + rect.width / 2 : event.clientY < rect.top + rect.height / 2;
            const refNode = before ? target : target.nextSibling;
            if (refNode !== this.dragged && refNode !== this.dragged.nextSibling) {
                this.container.insertBefore(this.dragged, refNode);
            }
        }
        onDragEnd() {
            if (!this.dragged) return;
            const item = this.dragged;
            item.classList.remove(this.options.chosenClass || 'sortable-chosen', this.options.dragClass || 'sortable-drag');
            const newIndex = Array.prototype.indexOf.call(this.container.children, item);
            this.dragged = null;
            this.options.onEnd?.({ item, oldIndex: this.oldIndex, newIndex });
        }
    }
    global.Sortable = SortableLite;
}(window));
