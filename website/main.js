"use strict";
(function () {
  const ver = document.querySelector("[data-version]");
  if (ver) {
    fetch("https://api.github.com/repos/swamie/glint/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((rel) => {
        const tag = rel && typeof rel.tag_name === "string" ? rel.tag_name.replace(/^v/, "") : "";
        if (!/^\d+\.\d+\.\d+$/.test(tag)) return;
        const name = /^Glint v?(\d+\.\d+\.\d+)$/.exec(String(rel.name || "").trim());
        ver.textContent = `v${name ? name[1] : tag}`;
        ver.hidden = false;
      })
      .catch(() => {});
  }

  const DL = "https://github.com/swamie/glint/releases/latest/download/GlintSetup.exe";
  const UNSIGNED = "https://learn.microsoft.com/windows/apps/package-and-deploy/smartscreen-reputation";
  const WORDS = {
    ko: {
      title: "Glint · Windows용 가벼운 클리퍼",
      skip: "본문으로 건너뛰기",
      features: "기능", install: "설치", download: "다운로드",
      h1: "필요한 건 다 갖춘 가벼운 클리퍼.",
      lede: "키 하나로 게임이나 바탕 화면의 방금 그 순간을 저장하세요.",
      cta: "Windows용 다운로드", free: "무료. Windows 10, 11. 파일은 1.2 MB이고, 설치 중에 최대 120 MB를 더 내려받아요.",
      warn: "Glint는 아직 서명되지 않아서 Windows가 파란 경고 창을 띄울 수 있어요. 추가 정보를 누른 다음 실행을 누르세요.",
      copy: "링크 복사", copied: "복사했어요", other: "Glint는 Windows 10과 11에서 실행돼요. 링크를 복사해서 PC에서 여세요.",
      f1h: "내장 편집기",
      f1p: "진짜 타임라인에서 자르고, 속도를 바꾸고, 확대하고, 글자와 블러, 음악을 넣으세요. 게임, 음성 채팅, 마이크는 따로 된 트랙에 남아요.",
      f2h: "필요한 것만 더하세요",
      f2p: "스트리밍, 자막, 그리고 TikTok, Shorts, Reels용 세로 영상을 위한 선택형 플러그인.",
      f3h: "내 취향대로",
      f3p: "테마를 고르고, 색을 바꾸고, 직접 CSS를 써도 돼요.",
      n1h: "네이티브 렌더링",
      n1p: "클립에 보간 모션 블러와 색 보정을 더하세요. 전부 내 PC에서 렌더링해요.",
      n2h: "PC에 부담이 적어요",
      n2p: "Medal 같은 앱의 약 3분의 1만큼만 자원을 써요. 키를 기다리는 동안 CPU는 약 1%예요.",
      before: "전", after: "후", c1: "모션 블러", c2: "색 보정", cmpDrag: "끌어서 전과 후를 비교하세요",
      extras: "이것도 들어 있어요:",
      x1: "Discord용 압축", x2: "GIF 내보내기", x3: "YouTube용 업스케일", x4: "모션 블러",
      x5: "Medal, ShadowPlay, Outplayed, SteelSeries Moments에서 가져오기",
      s1: `<a href="${DL}">GlintSetup.exe</a>를 다운로드하세요.`,
      s2: `실행하세요. "Windows의 PC 보호" 창이 뜨면 추가 정보를 누른 다음 실행을 누르세요. Glint가 <a href="${UNSIGNED}" rel="noopener">서명되지 않은</a> 앱이라서 Windows가 경고해요.`,
      s3: "게임에서 <kbd>F8</kbd>을 누르세요.",
      updates: "Glint는 스스로 업데이트해요.",
      defender: "Microsoft Defender가 Glint를 차단하면 설치 프로그램에서 Glint 폴더를 Defender 제외 항목에 추가할 수 있어요. 선택 사항이고 기본으로 꺼져 있어요. 직접 하려면: Windows 보안 > 바이러스 및 위협 방지 > 설정 관리 > 제외.",
      language: "언어", links: "링크", product: "제품", plugins: "플러그인", whatsnew: "새로운 기능",
      resources: "자료", guide: "가이드", memory: "메모리와 비교", credits: "크레딧", privacy: "개인정보처리방침", terms: "이용약관", bug: "버그 신고",
      source: "개발자", sourcecode: "소스 코드", licence: "라이선스", writeplugin: "플러그인 만들기",
      footnote: "무료이고 오픈 소스예요. 게임 이름은 각 소유자의 것이에요.",
      altLibrary: "게임별로 클립이 정리된 Glint 라이브러리", altEditor: "타임라인에 클립이 놓인 편집기",
      altPlugins: "플러그인 목록", altThemes: "테마 선택",
    },
    el: {
      title: "Glint · Ελαφρύ clipper για Windows",
      skip: "Μετάβαση στο περιεχόμενο",
      features: "Λειτουργίες", install: "Εγκατάσταση", download: "Λήψη",
      h1: "Ελαφρύ clipper με όλα όσα χρειάζεσαι.",
      lede: "Πάτα ένα πλήκτρο για να κρατήσεις τις τελευταίες στιγμές του παιχνιδιού ή της οθόνης σου.",
      cta: "Λήψη για Windows", free: "Δωρεάν. Windows 10 και 11. Το αρχείο είναι 1,2 MB και κατεβάζει έως 120 MB ακόμα στην εγκατάσταση.",
      warn: "Τα Windows μπορεί να δείξουν μια μπλε προειδοποίηση, γιατί το Glint δεν έχει ακόμα ψηφιακή υπογραφή. Διάλεξε Περισσότερες πληροφορίες και μετά Εκτέλεση οπωσδήποτε.",
      copy: "Αντιγραφή συνδέσμου", copied: "Αντιγράφηκε", other: "Το Glint τρέχει σε Windows 10 και 11. Αντίγραψε τον σύνδεσμο και άνοιξέ τον στον υπολογιστή σου.",
      f1h: "Ενσωματωμένος επεξεργαστής",
      f1p: "Κόψε, άλλαξε ταχύτητα, κάνε ζουμ, πρόσθεσε κείμενο, θόλωμα και μουσική σε ένα κανονικό χρονολόγιο. Το παιχνίδι, η φωνητική συνομιλία και το μικρόφωνο μένουν σε ξεχωριστά κανάλια.",
      f2h: "Πρόσθεσε ό,τι χρειάζεσαι",
      f2p: "Προαιρετικά πρόσθετα για streaming, υπότιτλους και κάθετα βίντεο για TikTok, Shorts και Reels.",
      f3h: "Εξατομίκευση",
      f3p: "Διάλεξε θέμα, άλλαξε τα χρώματα ή γράψε το δικό σου CSS.",
      n1h: "Εγγενές rendering",
      n1p: "Πρόσθεσε motion blur με παρεμβολή καρέ και διόρθωση χρώματος στα κλιπ σου. Όλα γίνονται στον υπολογιστή σου.",
      n2h: "Ελαφρύ για τον υπολογιστή σου",
      n2p: "Περίπου το ένα τρίτο των πόρων που χρειάζονται εφαρμογές όπως το Medal. Περίπου 1% CPU όσο περιμένει το πλήκτρο σου.",
      before: "Πριν", after: "Μετά", c1: "Motion blur", c2: "Διόρθωση χρώματος", cmpDrag: "Σύρε για να συγκρίνεις το πριν και το μετά",
      extras: "Έχει ακόμα:",
      x1: "Συμπίεση για Discord", x2: "Εξαγωγή GIF", x3: "Αναβάθμιση ανάλυσης για YouTube", x4: "Motion blur",
      x5: "Εισαγωγή από Medal, ShadowPlay, Outplayed και SteelSeries Moments",
      s1: `Κατέβασε το <a href="${DL}">GlintSetup.exe</a>.`,
      s2: `Τρέξε το. Αν τα Windows δείξουν «Τα Windows προστάτευσαν τον υπολογιστή σας», διάλεξε Περισσότερες πληροφορίες και μετά Εκτέλεση οπωσδήποτε. Τα Windows το επισημαίνουν επειδή το Glint είναι <a href="${UNSIGNED}" rel="noopener">ανυπόγραφο</a>.`,
      s3: "Πάτα <kbd>F8</kbd> μέσα σε ένα παιχνίδι.",
      updates: "Το Glint ενημερώνεται μόνο του.",
      defender: "Αν το Microsoft Defender μπλοκάρει το Glint, η εγκατάσταση μπορεί να προσθέσει τον φάκελο του Glint στις εξαιρέσεις του Defender. Είναι προαιρετικό και κλειστό από προεπιλογή. Για να το κάνεις μόνος σου: Ασφάλεια των Windows, Προστασία από ιούς και απειλές, Διαχείριση ρυθμίσεων, Εξαιρέσεις.",
      language: "Γλώσσα", links: "Σύνδεσμοι", product: "Προϊόν", plugins: "Πρόσθετα", whatsnew: "Τι νέο υπάρχει",
      resources: "Πόροι", guide: "Οδηγός", memory: "Μνήμη και σύγκριση", credits: "Ευχαριστίες", privacy: "Πολιτική απορρήτου", terms: "Όροι χρήσης", bug: "Αναφορά σφάλματος",
      source: "Προγραμματιστές", sourcecode: "Πηγαίος κώδικας", licence: "Άδεια", writeplugin: "Γράψε ένα πρόσθετο",
      footnote: "Δωρεάν και ανοιχτού κώδικα. Τα ονόματα των παιχνιδιών ανήκουν στους κατόχους τους.",
      altLibrary: "Η βιβλιοθήκη του Glint με τα κλιπ ανά παιχνίδι", altEditor: "Ο επεξεργαστής με ένα κλιπ στο χρονολόγιο",
      altPlugins: "Η λίστα των πρόσθετων", altThemes: "Η επιλογή θέματος",
    },
  };

  const pick = document.querySelector("[data-lang]");
  if (pick) {
    const en = { title: document.title };
    const each = (attr, fn) => document.querySelectorAll(`[${attr}]`).forEach((el) => fn(el, el.getAttribute(attr)));
    each("data-i18n", (el, k) => { en[k] = el.textContent; });
    each("data-i18n-html", (el, k) => { en[k] = el.innerHTML; });
    each("data-i18n-alt", (el, k) => { en[k] = el.alt; });
    each("data-i18n-title", (el, k) => { en[k] ??= el.title; });

    const setLang = (lang) => {
      const w = WORDS[lang] || {};
      const t = (k) => w[k] ?? en[k];
      document.documentElement.lang = WORDS[lang] ? lang : "en";
      document.title = t("title");
      each("data-i18n", (el, k) => { el.textContent = t(k); });
      each("data-i18n-html", (el, k) => { el.innerHTML = t(k); });
      each("data-i18n-alt", (el, k) => { el.alt = t(k); });
      each("data-i18n-title", (el, k) => { el.title = t(k); el.setAttribute("aria-label", t(k)); });
      pick.value = WORDS[lang] ? lang : "en";
    };

    let lang = "";
    try { lang = localStorage.getItem("glint.site.lang") || ""; } catch { /* private window: not remembered */ }
    if (!lang) lang = (navigator.language || "en").slice(0, 2).toLowerCase();
    if (WORDS[lang]) setLang(lang);
    pick.addEventListener("change", () => {
      setLang(pick.value);
      try { localStorage.setItem("glint.site.lang", pick.value); } catch {}
    });
  }

  const system = /Windows/.test(navigator.userAgent) ? "windows" : "other";
  document.querySelectorAll("[data-on]").forEach((el) => { el.hidden = el.dataset.on !== system; });
  if (system === "other") document.querySelectorAll("a[data-dl]").forEach((a) => { a.href = "./#top"; });

  document.querySelectorAll("[data-copy]").forEach((button) => {
    const said = button.parentElement.querySelector("[data-copied]");
    let hide = 0;
    button.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(button.dataset.copy); }
      catch { return window.prompt(button.textContent.trim(), button.dataset.copy); }
      said.hidden = false;
      clearTimeout(hide);
      hide = setTimeout(() => { said.hidden = true; }, 2500);
    });
  });

  document.querySelectorAll("figure.cmp").forEach((c) => {
    const r = c.querySelector("input");
    r.addEventListener("input", () => c.style.setProperty("--pos", `${r.value}%`));
    const [a, b] = c.querySelectorAll("video");
    if (a && b) a.addEventListener("timeupdate", () => { if (Math.abs(b.currentTime - a.currentTime) > 0.08) b.currentTime = a.currentTime; });
  });

  const clipStages = new Set([...document.querySelectorAll(".cmp-stage video")].map((v) => v.closest(".cmp-stage")));
  if (clipStages.size) {
    const nearView = new IntersectionObserver((entries) => {
      for (const e of entries) {
        e.target.querySelectorAll("video").forEach((v) => { if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); });
      }
    }, { rootMargin: "100% 0px" });
    clipStages.forEach((s) => nearView.observe(s));
  }

  const stages = [...document.querySelectorAll(".stage")];
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle("is-live", e.isIntersecting);
  }, { threshold: 0.2 });
  stages.forEach((s) => io.observe(s));
})();
