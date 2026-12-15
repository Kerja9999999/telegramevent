
const axios = require("axios");

const API = "https://en.awoara.com.cn/mer/store/order/smart_order/lst";
const DETAIL_API = "https://en.awoara.com.cn/mer/store/order/smart_order/detail";

const LIST_TIMEOUT = 30000;
const DETAIL_TIMEOUT = 15000;
const BATCH_SIZE = 8;
const LIST_CACHE_TTL = 60 * 1000;
const RETRY_DELAY_MS = 3000;
const MAX_RETRIES = 2;

let ordersCache = {
    data: null,
    updatedAt: null
};

const detailCache = new Map();
const detailInFlight = new Map();
let listInFlight = null;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function isTemporaryError(error) {
    const status = error.response?.status;

    return (
        !status ||
        status === 408 ||
        status === 425 ||
        status === 429 ||
        status >= 500 ||
        error.code === "ECONNABORTED" ||
        error.code === "ETIMEDOUT"
    );
}

async function requestWithRetry(request, label) {
    let lastError;

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
            return await request();
        } catch (error) {
            lastError = error;

            if (attempt >= MAX_RETRIES || !isTemporaryError(error)) {
                break;
            }

            const wait = RETRY_DELAY_MS * (attempt + 1);

            console.warn(
                `${label}: retry ${attempt + 1}/${MAX_RETRIES} in ${wait}ms`,
                error.response?.status || error.message
            );

            await sleep(wait);
        }
    }

    throw lastError;
}

async function fetchOrders() {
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

async function getOrders() {
    const now = Date.now();

    if (
        Array.isArray(ordersCache.data) &&
        ordersCache.updatedAt &&
        now - ordersCache.updatedAt < LIST_CACHE_TTL
    ) {
        return {
            list: ordersCache.data,
            updatedAt: ordersCache.updatedAt,
            stale: false
        };
    }

    if (!listInFlight) {
        listInFlight = requestWithRetry(
            fetchOrders,
            "AWOARA ORDER LIST"
        )
            .then(list => {
                ordersCache = {
                    data: list,
                    updatedAt: Date.now()
                };

                return ordersCache;
            })
            .finally(() => {
                listInFlight = null;
            });
    }

    try {
        const cache = await listInFlight;

        return {
            list: cache.data,
            updatedAt: cache.updatedAt,
            stale: false
        };
    } catch (error) {
        if (Array.isArray(ordersCache.data) && ordersCache.updatedAt) {
            console.error(
                "AWOARA LIST FAILED; USING CACHED LIST:",
                error.message
            );

            return {
                list: ordersCache.data,
                updatedAt: ordersCache.updatedAt,
                stale: true
            };
        }

        throw error;
    }
}

async function fetchDetail(orderSn) {
    const res = await axios.get(DETAIL_API, {
        headers: {
            "X-Token": process.env.AWORA_TOKEN,
            Accept: "application/json"
        },
        params: {
            id: orderSn
        },
        timeout: DETAIL_TIMEOUT
    });

    return res.data?.data || null;
}

async function getDetail(orderSn) {
    const cached = detailCache.get(orderSn);

    if (cached) {
        return {
            data: cached.data,
            stale: false,
            updatedAt: cached.updatedAt
        };
    }

    if (!detailInFlight.has(orderSn)) {
        const promise = requestWithRetry(
            () => fetchDetail(orderSn),
            `AWOARA DETAIL ${orderSn}`
        )
            .then(data => {
                if (data) {
                    detailCache.set(orderSn, {
                        data,
                        updatedAt: Date.now()
                    });

                    if (detailCache.size > 2000) {
                        const oldestKey = detailCache.keys().next().value;
                        detailCache.delete(oldestKey);
                    }
                }

                return data;
            })
            .finally(() => {
                detailInFlight.delete(orderSn);
            });

        detailInFlight.set(orderSn, promise);
    }

    try {
        const data = await detailInFlight.get(orderSn);

        return {
            data,
            stale: false,
            updatedAt: Date.now()
        };
    } catch (error) {
        if (cached?.data) {
            console.error(
                `AWOARA DETAIL FAILED; USING CACHE ${orderSn}:`,
                error.message
            );

            return {
                data: cached.data,
                stale: true,
                updatedAt: cached.updatedAt
            };
        }

        throw error;
    }
}

function parseOrderDate(order) {
    if (!order?.create_time) return null;

    const date = new Date(
        String(order.create_time).replace(" ", "T")
    );

    if (Number.isNaN(date.getTime())) return null;

    // Сохраняем прежнюю коррекцию времени +6 часов.
    date.setHours(date.getHours() + 6);

    return date;
}

function getOrderAmount(order, info) {
    let amount = 0;

    // VIP-карта: сохраняем прежнюю формулу.
    if (
        Number(info?.card_type) === 2 &&
        Number(info?.amount_receivable) > 0
    ) {
        amount = Number(info.amount_receivable) / 100;
    } else {
        amount = Number(info?.amount_received || 0) / 100;
    }

    // Если детализация отсутствует, используем сумму из списка.
    if (!info) {
        amount = Number(order?.amount_received || 0) / 100;
    }

    // Сохраняем прежний расчёт для оплаты монетами.
    if (order?.pay_type === "coin") {
        amount = amount / 2;
    }

    return amount;
}

async function getStatistics(startDate, endDate) {
    console.log("========== STATISTICS START ==========");

    const ordersResult = await getOrders();
    const orders = ordersResult.list;

    console.log("STATISTICS ORDERS RECEIVED:", orders.length);

    const start = new Date(startDate);
    const end = new Date(endDate);

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw new Error("Неверный формат даты статистики");
    }

    // Включаем весь последний день периода.
    end.setHours(23, 59, 59, 999);

    const filteredOrders = orders.filter(order => {
        const date = parseOrderDate(order);

        return date && date >= start && date <= end;
    });

    console.log(
        "STATISTICS ORDERS IN PERIOD:",
        filteredOrders.length
    );

    let total = 0;
    let cash = 0;
    let card = 0;
    let usersTotal = 0;
    let detailFallbackCount = 0;
    let detailsStale = false;

    const sortedOrders = [...filteredOrders].reverse();

    for (
        let i = 0;
        i < sortedOrders.length;
        i += BATCH_SIZE
    ) {
        const batch = sortedOrders.slice(i, i + BATCH_SIZE);

        const results = await Promise.all(
            batch.map(async order => {
                const orderSn = order.order_sn;

                try {
                    const detailResult = await getDetail(orderSn);

                    if (detailResult.stale) {
                        detailsStale = true;
                    }

                    if (!detailResult.data) {
                        detailFallbackCount++;

                        return {
                            order,
                            amount: getOrderAmount(order, null)
                        };
                    }

                    return {
                        order,
                        amount: getOrderAmount(
                            order,
                            detailResult.data
                        )
                    };
                } catch (error) {
                    console.error(
                        "DETAIL ERROR:",
                        orderSn,
                        error.message
                    );

                    detailFallbackCount++;

                    return {
                        order,
                        amount: getOrderAmount(order, null)
                    };
                }
            })
        );

        for (const result of results) {
            const amount = result.amount;
            const payType = result.order.pay_type;

            total += amount;

            if (payType === "credit") {
                card += amount;
                usersTotal++;
            } else {
                cash += amount;
            }
        }

        console.log(
            "STATISTICS DETAILS PROCESSED:",
            Math.min(i + BATCH_SIZE, sortedOrders.length),
            "/",
            sortedOrders.length
        );
    }

    const isStale = ordersResult.stale || detailsStale;

    const result = {
        total,
        cash,
        card,
        usersTotal,
        ordersCount: filteredOrders.length,

        isStale,
        dataUpdatedAt: ordersResult.updatedAt,
        detailFallbackCount,

        dataWarning: (
            isStale || detailFallbackCount > 0
        )
    };

    console.log("========== STATISTICS COMPLETE ==========");
    console.log("TOTAL:", total);
    console.log("CASH:", cash);
    console.log("CARD:", card);
    console.log("USERS:", usersTotal);
    console.log("ORDERS:", filteredOrders.length);
    console.log("STALE DATA:", isStale);
    console.log("DETAIL FALLBACKS:", detailFallbackCount);

    return result;
}

module.exports = {
    getStatistics
};
