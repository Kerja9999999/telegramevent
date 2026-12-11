
const axios = require("axios");
const bot = require("./telegramBot");

let offlineCount = 0;
let awoaraOnline = true;

// Время Латвии
function latviaTime() {
    return new Date().toLocaleString("lv-LV", {
        timeZone: "Europe/Riga",
        hour12: false
    });
}

// Отправка Telegram отдельно от проверки AWOARA
async function notifyTelegram(message) {
    try {
        await bot.sendMessage(
            process.env.TELEGRAM_CHAT_ID,
            message
        );
        console.log("Telegram notification sent");
    } catch (e) {
        console.error("Telegram notification error:", e.message);
    }
}

async function checkAwoara() {

    try {
        const start = Date.now();

        const res = await axios.get(
            "https://en.awoara.com.cn/mer/store/order/smart_order/lst",
            {
                headers: {
                    "X-Token": process.env.AWORA_TOKEN,
                    Accept: "application/json"
                },
                params: {
                    page: 1,
                    limit: 1,
                    type: 1
                },
                timeout: 15000
            }
        );

        // Проверяем, что API действительно вернул список заказов
        if (!Array.isArray(res.data?.data?.list)) {
            throw new Error("Invalid AWOARA API response");
        }

        const ping = Date.now() - start;

        console.log(`AWOARA ONLINE: ${ping} ms`);

        offlineCount = 0;

        // Если связь восстановилась
        if (!awoaraOnline) {

            awoaraOnline = true;

            await notifyTelegram(
`✅ ALB CARWASH

🟢 AWOARA ONLINE

📡 Ping: ${ping} ms

🕒 ${latviaTime()}

Связь с автомойкой восстановлена.`
            );
        }

    } catch (e) {

        offlineCount++;

        console.log(
            `AWOARA offline (${offlineCount}/2):`,
            e.message
        );

        // Только после двух неудачных проверок
        if (offlineCount >= 2 && awoaraOnline) {

            awoaraOnline = false;

            await notifyTelegram(
`🚨 ALB CARWASH

❌ AWOARA OFFLINE

🕒 ${latviaTime()}

Автомойка не отвечает более 2 минут.`
            );
        }
    }
}

// Первая проверка
checkAwoara();

// Проверка каждую минуту
setInterval(checkAwoara, 60000);
