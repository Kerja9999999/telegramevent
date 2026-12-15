const axios = require("axios");
const bot = require("./telegramBot");

let offlineCount = 0;
const OFFLINE_THRESHOLD = 3;
let awoaraOnline = true;

// Реальное время Латвии
function latviaTime() {
    return new Date().toLocaleString("lv-LV", {
        timeZone: "Europe/Riga",
        hour12: false
    });
}

async function checkAwoara() {

    try {

        const start = Date.now();

        await axios.get(
            "https://en.awoara.com.cn/mer/store/order/smart_order/lst",
            {
                headers: {
                    "X-Token": process.env.AWORA_TOKEN
                },
                params: {
                    page: 1,
                    limit: 1,
                    type: 1
                },
                timeout: 15000
            }
        );

        const ping = Date.now() - start;

        // Если ранее была авария
        if (!awoaraOnline) {

            awoaraOnline = true;
            offlineCount = 0;

            await bot.sendMessage(
                process.env.TELEGRAM_CHAT_ID,

`✅ ALB CARWASH

🟢 AWOARA ONLINE

📡 Ping: ${ping} ms

🕒 ${latviaTime()}

Связь с автомойкой восстановлена.`
            );

        }

        offlineCount = 0;

    } catch (e) {

        offlineCount++;

        console.log(
            `AWOARA offline (${offlineCount}/2):`,
            e.message
        );

        // OFFLINE только после трёх подряд неудачных проверок.
        // Проверка запускается раз в минуту, поэтому одиночный тайм-аут не создаст тревогу.
        if (offlineCount >= OFFLINE_THRESHOLD && awoaraOnline) {

            awoaraOnline = false;

            await bot.sendMessage(
                process.env.TELEGRAM_CHAT_ID,

`🚨 ALB CARWASH

❌ AWOARA OFFLINE

🕒 ${latviaTime()}

Три проверки подряд не получили ответ от AWOARA (примерно 3 минуты).`
            );

        }

    }

}

// Первая проверка
checkAwoara();

// Далее каждую минуту
setInterval(checkAwoara, 60000);
