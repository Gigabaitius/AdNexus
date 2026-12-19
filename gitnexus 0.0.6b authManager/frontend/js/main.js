import { checkAuth } from "./auth.js";

async function loadHTML(url, containerId) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Ошибка ${response.status}`);
    const html = await response.text();
    document.getElementById(containerId).innerHTML = html;
  } catch (err) {
    console.error("Ошибка при загрузке внешнего HTML:", err);
  }
}

/* Бургер меню */
document.addEventListener("DOMContentLoaded", async () => {

  console.log('=== main.js loaded ===');
  console.log('Current page:', window.location.pathname);

  // Логируем все изменения DOM
  if (window.location.pathname.includes('admin.html')) {
    console.log('Admin page detected in main.js');

    // Отслеживаем вызовы loadHTML
    const originalLoadHTML = window.loadHTML;
    window.loadHTML = async function (...args) {
      console.log('loadHTML called with:', args);
      if (originalLoadHTML) {
        return originalLoadHTML.apply(this, args);
      }
    };
  }

  await loadHTML("partials/header.html", "header"); //подгрузка header
  await loadHTML("partials/footer.html", "footer"); //подгрузка footer

  const burger = document.getElementById("burger");
  const navLinks = document.getElementById("nav-links");
  burger.addEventListener("click", () => {
    navLinks.classList.toggle("active");
  });

  document.addEventListener("click", (event) => {
    // Закрытие меню при клике вне
    if (!burger.contains(event.target) && !navLinks.contains(event.target)) {
      navLinks.classList.remove("active");
    }
  });

  const logLnk = document.getElementById("login-lnk");
  const regLnk = document.getElementById("register-lnk");
  const accLnk = document.getElementById("account-lnk");
  const exitLnk = document.getElementById("account-exit-lnk");
  if (!window.location.pathname.includes('admin.html')) {
    const user = await checkAuth();
    if (user) {
      logLnk.classList.add("hidden");
      regLnk.classList.add("hidden");
      accLnk.classList.remove("hidden");
      exitLnk.classList.remove("hidden");
    } else {
      logLnk.classList.remove("hidden");
      regLnk.classList.remove("hidden");
      accLnk.classList.add("hidden");
      exitLnk.classList.add("hidden");
    }

    exitLnk.addEventListener("click", () => {
      localStorage.removeItem("token"); // удалишь токен
      localStorage.removeItem("user");  // также удалишь данные user, если ты их хранишь
      window.location.reload();
    });
  }
});


