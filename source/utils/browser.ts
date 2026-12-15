import { APPROVAL_EVENT, FIREFOX_EVENT_PAGE } from './approvalClient';

export const getController = () => {
  // const { controller } = browser.extension.getBackgroundPage();
  // if (controller) return controller;
  // chrome.runtime.reload();
  const controller = window?.controller;
  return controller;
};

export const dispatchBackgroundEvent = (eventName: string, data: any) => {
  if (FIREFOX_EVENT_PAGE) {
    chrome.runtime.sendMessage(
      {
        type: APPROVAL_EVENT,
        eventName,
        detail: JSON.stringify(data),
      },
      () => void chrome.runtime.lastError
    );
    return;
  }
  if (!navigator.serviceWorker || !navigator.serviceWorker.controller) {
    return;
  }
  navigator.serviceWorker.controller.postMessage({
    eventName,
    detail: JSON.stringify(data),
  });
};

export const reload = () => {
  chrome.runtime.reload();
};
