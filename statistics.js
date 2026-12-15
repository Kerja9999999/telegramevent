
const axios = require("axios");

const API = "https://en.awoara.com.cn/mer/store/order/smart_order/lst";
const DETAIL_API = "https://en.awoara.com.cn/mer/store/order/smart_order/detail";

const LIST_TIMEOUT = 30000;
const DETAIL_TIMEOUT = 15000;
const BATCH_SIZE = 8;

async function getOrders() {
    if (!process.env.AWORA_TOKEN) {
        throw new Error("AWORA_TOKEN не настроен в Render Environment");
    }

    const res = await axios.get(API, {
        headers: {
            "X-Token": process.env.AWORA_TOKEN,
            Accept: "application/json"
        },
        timeout: LIST_TIMEOUT,
        params: {
            order_sn: "",
            order_type: -1,
            keywords: "",
            membercard: "",
            status: "",
            date: "",
            page: 1,
            limit: 500,
            type: 1,
            username: "",
            order_id: "",
            activity_type: "",
            location_id: "",
            device_id: "",
            pay_type: "",
            open_type: "",
            min: 0,
            max: 0,
            machine_type: "",
            order_ch: "",
            is_api: 0
        }
    });

    const list = res.data?.data?.list;

    if (!Array.isArray(list)) {
        throw new Error("AWOARA: data.list отсутствует или не является массивом");
    }

    return list;
}

async function getDetail(orderSn) {
    const res = await axios.get(DETAIL_API, {
        headers: {
            "X-Token": process.env.AWORA_TOKEN,
            Accept: "application/json"
        },
        params: { id: orderSn },
        timeout: DETAIL_TIMEOUT
    });

    return res.data?.data;
}

function parseOrderDate(order) {
    if (!order?.create_time) return null;

    const date = new Date(
        String(order.create_time).replace(" ", "T")
    );

    if (Number.isNaN(date.getTime())) return null;

    // Сохраняем прежнюю коррекцию времени.
    date.setHours(date.getHours() + 6);

    return date;
}

async function getOrderAmount(order) {
    let amount = 0;
    let vip = 0;
    let vipTotal = 0;

    try {
        const detail = await getDetail(order.order_sn);
        const info = detail?.body?.data?.order_info;

        if (info) {
            if (
                Number(info.card_type) === 2 &&
                Number(info.amount_receivable || 0) > 0
            ) {
                amount = Number(info.amount_receivable) / 100;
                vip = 1;
                vipTotal = amount;
            } else {
                amount = Number(info.amount_received || 0) / 100;
            }
        } else {
            amount = parseFloat(order.amount_received || 0);
        }

    } catch (error) {
        console.error(
            `STATISTICS DETAIL ERROR (${order.order_sn}):`,
            error.message
        );

        // Прежний резервный расчёт.
        amount = parseFloat(order.amount_received || 0);
    }

    if (!Number.isFinite(amount)) amount = 0;

    return { amount, vip, vipTotal };
}

async function getStatistics(startDate, endDate) {
    if (
        !(startDate instanceof Date) ||
        !(endDate instanceof Date) ||
        Number.isNaN(startDate.getTime()) ||
        Number.isNaN(endDate.getTime()) ||
        endDate < startDate
    ) {
        throw new Error("Некорректный период статистики");
    }

    console.log(
        "STATISTICS START:",
        startDate.toISOString(),
        "→",
        endDate.toISOString()
    );

    const orders = await getOrders();

    console.log("STATISTICS ORDERS RECEIVED:", orders.length);

    // Сначала отбираем заказы нужного периода.
    const selectedOrders = [];

    for (const order of orders) {
        const date = parseOrderDate(order);

        if (!date) {
            console.log("Invalid order date:", order?.order_sn);
            continue;
        }

        if (date >= startDate && date <= endDate) {
            selectedOrders.push(order);
        }
    }

    selectedOrders.reverse();

    console.log(
        "STATISTICS ORDERS IN PERIOD:",
        selectedOrders.length
    );

    let total = 0;
    let count = 0;
    let firstOrder = "";
    let lastOrder = "";
    let card = 0;
    let coin = 0;
    let vip = 0;
    let vipTotal = 0;
    let usersTotal = 0;

    // Загружаем детали группами по 8 заказов.
    for (
        let i = 0;
        i < selectedOrders.length;
        i += BATCH_SIZE
    ) {
        const batch = selectedOrders.slice(i, i + BATCH_SIZE);

        const results = await Promise.all(
            batch.map(order => getOrderAmount(order))
        );

        for (let j = 0; j < batch.length; j++) {
            const order = batch[j];
            const result = results[j];

            let amount = result.amount;

            // Монеты: прежняя формула 50%.
            if (order.pay_type === "coin") {
                amount = amount / 2;
                coin += amount;
            }

            total += amount;
            count++;

            if (order.pay_type === "credit") {
                card += amount;
                usersTotal += amount;
            }

            vip += result.vip;
            vipTotal += result.vipTotal;
        }

        console.log(
            `STATISTICS DETAILS PROCESSED: ${
                Math.min(i + batch.length, selectedOrders.length)
            }/${selectedOrders.length}`
        );
    }

    if (selectedOrders.length) {
        firstOrder = selectedOrders[0].order_sn;
        lastOrder = selectedOrders[selectedOrders.length - 1].order_sn;
    }

    const hours = Math.max(
        1,
        (endDate - startDate) / (1000 * 60 * 60)
    );

    const revenuePerHour = total / hours;
    const carsPerHour = count / hours;

    const result = {
        total,
        count,
        average: count ? total / count : 0,
        revenuePerHour,
        carsPerHour,
        firstOrder,
        lastOrder,
        card,
        coin,
        vip,
        vipTotal,
        usersTotal
    };

    console.log(
        "STATISTICS COMPLETE:",
        JSON.stringify({
            total: result.total,
            count: result.count,
            vip: result.vip
        })
    );

    return result;
}

module.exports = {
    getStatistics
};
