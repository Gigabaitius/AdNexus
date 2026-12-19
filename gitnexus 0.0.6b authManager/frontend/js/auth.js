export async function checkAuth() {
  const token = localStorage.getItem("token");

  if (!token) return null;
  const refreshToken = localStorage.getItem("refreshToken");

  try {
    const res = await fetch("http://localhost:3000/api/users/me", { //ACCESS 1
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json"
      }
    });

    if (res.status === 401 && refreshToken) { // REFRESH
      console.log(`Trying to refresh access token...`);
      const refreshRes = await fetch("http://localhost:3000/api/users/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken })
      });
      console.log(`refreshRes fetch returned: ${refreshRes.json()}`); //debug
      if (refreshRes.ok) {
        console.log(`Refresh successful!`);
        
        const data = await refreshRes.json();
        console.log(`Refresh fetch respond:`, data); //debug
        localStorage.setItem("token", data.tokens.accessToken);
        localStorage.setItem("refreshToken", data.tokens.refreshToken);
        return checkAuth();
      } else {
        console.log(`Refresh fetch respond:`, refreshRes); //debug
        console.log(`Refresh failed`);
        // Refresh токен невалидный
        localStorage.removeItem("token");
        localStorage.removeItem("refreshToken");
        window.location.href = "login.html";
        return null;
      }
    }

    if (!res.ok) return null;
    
    return await res.json();
  } catch (error) {
    console.error("Auth check error:", error);
    return null;
  }
}

/*
export async function checkAdmin() {
  const token = localStorage.getItem("token");
  if (!token) return null;

  const res = await fetch("http://localhost:3000/api/admin", {
    headers: { Authorization: "Bearer " + token }
  });

  if (res.status === 403 || res.status === 401) return null;
  if (!res.ok) return null;

  return true;
}
*/


/* Внедрение в файлы .js страниц

В index.js:
import { checkAuth } from "./auth.js";

document.addEventListener("DOMContentLoaded", async () => {
  const user = await checkAuth();
  if (user) {
    document.getElementById("account-link").textContent = `👋 ${user.username}`;
  } else {
    window.location.href = "/login.html";
  }
});

В index.html:
<script type="module" src="index.js"></script>
Важно: у тега <script> должен быть type="module", иначе import не сработает. */

/* checkAuth() при нажатии на ссылку:

document.getElementById("dashboard-link").addEventListener("click", async (e) => {
    e.preventDefault(); // отменяем переход по ссылке

    const user = await checkAuth();
    if (user) {
      window.location.href = "/dashboard.html";
    } else {
      alert("Please log in first.");
      window.location.href = "/login.html";
    }
  });

*/