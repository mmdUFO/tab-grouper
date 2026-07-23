// Minimal themeable dropdown, standing in for a native <select>. Native
// <select> option lists are rendered by the OS/browser chrome and can't be
// restyled or animated with CSS — this widget replaces that with a fully
// CSS-controlled listbox, while keeping the same .value / 'change' event
// surface so the rest of popup.js can treat it like a normal <select>.
//
// Expected markup:
//   <div class="cs" id="...">
//     <button type="button" class="cs-trigger"><span class="cs-trigger-label"></span><svg class="cs-chevron">...</svg></button>
//     <div class="cs-list"></div>
//   </div>

class CustomSelect {
  constructor(containerEl) {
    this.container = containerEl;
    this.trigger = containerEl.querySelector(".cs-trigger");
    this.label = containerEl.querySelector(".cs-trigger-label");
    this.list = containerEl.querySelector(".cs-list");
    this._value = "";
    this._options = [];

    this.trigger.addEventListener("click", (e) => {
      e.stopPropagation();
      this.isOpen() ? this.close() : this.open();
    });

    document.addEventListener("click", (e) => {
      if (this.isOpen() && !this.container.contains(e.target) && !this.list.contains(e.target)) {
        this.close();
      }
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.isOpen()) this.close();
    });
  }

  isOpen() {
    return this.container.classList.contains("open");
  }

  open() {
    closeAllCustomSelects(this);
    const rect = this.trigger.getBoundingClientRect();
    this.list.style.position = "fixed";
    this.list.style.top = rect.bottom + 4 + "px";
    this.list.style.left = rect.left + "px";
    this.list.style.width = rect.width + "px";
    document.body.appendChild(this.list);
    // Force layout before adding the class so the CSS transition actually plays.
    void this.list.offsetHeight;
    this.container.classList.add("open");
    this.list.classList.add("open");
  }

  close() {
    this.container.classList.remove("open");
    this.list.classList.remove("open");
    if (this.list.parentElement === document.body) {
      this.container.appendChild(this.list);
    }
  }

  setOptions(options) {
    this._options = options;
    this.list.innerHTML = "";
    for (const opt of options) {
      const item = document.createElement("div");
      item.className = "cs-option";
      item.textContent = opt.label;
      item.dataset.value = opt.value;
      item.addEventListener("click", () => {
        this.value = opt.value;
        this.close();
        this.container.dispatchEvent(new Event("change"));
      });
      this.list.appendChild(item);
    }
    this._syncSelectedClass();
  }

  get value() {
    return this._value;
  }

  set value(v) {
    this._value = v;
    const opt = this._options.find((o) => o.value === v);
    this.label.textContent = opt ? opt.label : this._options[0] ? this._options[0].label : "";
    this._syncSelectedClass();
  }

  _syncSelectedClass() {
    for (const item of this.list.children) {
      item.classList.toggle("selected", item.dataset.value === this._value);
    }
  }
}

const _allCustomSelects = [];

function closeAllCustomSelects(except) {
  for (const cs of _allCustomSelects) {
    if (cs !== except) cs.close();
  }
}

function makeCustomSelect(containerEl) {
  const cs = new CustomSelect(containerEl);
  Object.defineProperty(containerEl, "value", {
    get() {
      return cs.value;
    },
    set(v) {
      cs.value = v;
    }
  });
  containerEl.setOptions = (opts) => cs.setOptions(opts);
  containerEl.closeDropdown = () => cs.close();
  _allCustomSelects.push(cs);
  return cs;
}
