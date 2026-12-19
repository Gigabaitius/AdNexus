/* Заготовка на логин */
document.addEventListener("DOMContentLoaded", () => {
  
  //Отправка формы логина
  document.getElementById("login-form")
    .addEventListener("submit", async function (event) {
      event.preventDefault(); // ⛔ Не даем браузеру перезагрузить страницу

      // Забираем значения
      const usernameOrEmail = document.getElementById("usernameOrEmail").value;
      const password = document.getElementById("password").value;
      const errorMessage = document.getElementById(
        "login-error-message"
      );

      // Проверка значений
      if (usernameOrEmail.length < 3) {
        errorMessage.textContent =
          "Field must be at least 3 characters long.";
        return;
      }

      // Отправка данных на сервер для полной проверки
      try {
        const res = await fetch("http://localhost:3000/api/users/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ usernameOrEmail, password }),
        });
        
        const data = await res.json();
        console.log(`Login fetch respond:`, data); //debug
        if (!res.ok) {
          //если respond не okay
          errorMessage.textContent = data.error || data.message || 'Login failed'; // ошибка с сервера (например, пользователь уже есть)
        } else {//если respond okay
          if (data.accessToken && data.refreshToken) {
            localStorage.setItem("token", data.accessToken);
            localStorage.setItem("refreshToken", data.refreshToken);
          }
          localStorage.setItem("user", JSON.stringify(data.user));
          console.log("Login successful for user:", data.user);
          if (data.user.is_admin) {
            window.location.href = "admin.html";
          } else {
            window.location.href = "dashboard.html"; // или другая страница для обычных пользователей
          }
        }
      } catch (err) {
        console.error("Ошибка при отправке:", err);
        errorMessage.textContent = "Server error.";
      }
    });
});
