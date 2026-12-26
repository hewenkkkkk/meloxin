import {createQueueService} from './queue-service.js';

const queue = createQueueService(chrome);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => sendResponse(await queue.handle(message, sender)))();
    return true;
});

chrome.tabs.onRemoved.addListener(async tabId => {
    try {
        await queue.removeTab(tabId);
    } catch (error) {
        console.warn('MeloXin 清理队列失败', error);
    }
});

chrome.tabs.onUpdated.addListener(async (tabId, change) => {
    if (!change.url && !change.status) return;
    try {
        await queue.urlChanged(tabId, change);
    } catch { /* 可能已关闭标签页。 */
    }
});

chrome.runtime.onInstalled.addListener(async () => {
    await chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
});
