// maunium-stickerpicker - A fast and simple Matrix sticker picker widget.
// Copyright (C) 2020 Tulir Asokan
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

import {
	getWidgetRoomId,
	replaceRoomImagePackEvents,
	updateRoomImagePackEvents,
} from "./image-packs.js?v=5"

const LOG_PREFIX = "[RoomImagePack]"
const log = (...args) => console.info(LOG_PREFIX, ...args)
const warn = (...args) => console.warn(LOG_PREFIX, ...args)

// Element Android/iOS use different Widget API integrations from Element Web.
// Keep mobile clients on the original Maunium sticker-picker protocol path.
const isMobileClient = navigator.userAgentData?.mobile === true ||
	/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
	(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)

export const supportsRoomImagePacks = !isMobileClient

const REQUESTED_CAPABILITIES = supportsRoomImagePacks
	? [
		"m.sticker",
		"org.matrix.msc2762.receive.state_event:m.room.image_pack",
		"org.matrix.msc2762.receive.state_event:im.ponies.room_emotes",
	]
	: ["m.sticker"]

const ROOM_STATE_CAPABILITIES = supportsRoomImagePacks
	? REQUESTED_CAPABILITIES.filter(capability => capability !== "m.sticker")
	: []

// Deliberately do not advertise MSC2762_UPDATE_STATE. Element's MSC2876
// read_events handler then reads the current room state (readRoomState)
// instead of filtering the currently loaded timeline. We still handle
// send_event for incremental state changes after the initial snapshot.
const SUPPORTED_VERSIONS = [
	"0.0.1",
	"0.0.2",
	"org.matrix.msc2762",
	"org.matrix.msc2876",
]

const ROOM_IMAGE_PACK_EVENT_TYPES = [
	"m.room.image_pack",
	"im.ponies.room_emotes",
]

let widgetId = null
let approvedCapabilities = new Set()
let roomStateCapabilityRequestSent = false
let nextWidgetRequestSequence = 0
let roomStateCapabilitiesReadyNotified = false
const pendingWidgetRequests = new Map()

function replyToWidgetRequest(event, request, response) {
	const targetOrigin = event.origin && event.origin !== "null" ? event.origin : "*"
	const message = {...request, response}
	log("Replying to Element Widget API request", {
		action: request.action,
		requestId: request.requestId,
		targetOrigin,
		responseError: !!response?.error,
	})
	if (isMobileClient) {
		// Match the original Maunium implementation used by Element mobile.
		window.parent.postMessage(message, targetOrigin)
	} else {
		const target = event.source
		if (target && typeof target.postMessage === "function") {
			target.postMessage(message, targetOrigin)
		} else {
			window.parent.postMessage(message, targetOrigin)
		}
	}
	log("Widget API response payload", {
		action: request.action,
		response,
	})
}

function requestRoomStateCapabilities(origin) {
	if (!supportsRoomImagePacks || !widgetId || roomStateCapabilityRequestSent) {
		return
	}

	roomStateCapabilityRequestSent = true
	const targetOrigin = origin && origin !== "null" ? origin : "*"
	const request = {
		api: "fromWidget",
		widgetId,
		requestId: "room-image-pack-capabilities-" + Date.now(),
		action: "org.matrix.msc2974.request_capabilities",
		data: {
			capabilities: ROOM_STATE_CAPABILITIES,
		},
	}

	log("Requesting MSC2974 room-state capabilities", {
		requestId: request.requestId,
		capabilities: ROOM_STATE_CAPABILITIES,
		targetOrigin,
	})

	window.parent.postMessage(request, targetOrigin)
}

function summarizeEvents(events) {
	if (!Array.isArray(events)) {
		return {validArray: false, receivedType: typeof events}
	}
	return {
		validArray: true,
		count: events.length,
		types: [...new Set(events.map(event => event?.type).filter(Boolean))],
		roomIds: [...new Set(events.map(event => event?.room_id).filter(Boolean))],
	}
}

export function hasRoomImagePackCapabilities() {
	return supportsRoomImagePacks &&
		ROOM_STATE_CAPABILITIES.every(capability => approvedCapabilities.has(capability))
}

function requestWidgetAction(action, data) {
	if (!widgetId) {
		return Promise.reject(new Error("Cannot request room state before the Widget API handshake has completed"))
	}

	const requestId = "room-image-pack-read-" + Date.now() + "-" + nextWidgetRequestSequence++
	const request = {
		api: "fromWidget",
		widgetId,
		requestId,
		action,
		data,
	}

	return new Promise((resolve, reject) => {
		const timeoutId = setTimeout(() => {
			pendingWidgetRequests.delete(requestId)
			reject(new Error("Element did not respond to " + action + " within 15 seconds"))
		}, 15000)

		pendingWidgetRequests.set(requestId, {
			action,
			timeoutId,
			resolve,
			reject,
		})

		log("Requesting current room state from Element", {
			action,
			requestId,
			data,
			roomId: getWidgetRoomId(),
		})
		window.parent.postMessage(request, "*")
	})
}

/**
 * Read the current room state from Element rather than relying on events
 * which happened to be pushed to the widget since it was opened.
 */
export async function reloadRoomImagePacks() {
	if (!supportsRoomImagePacks) {
		return []
	}

	const missingCapabilities = ROOM_STATE_CAPABILITIES.filter(
		capability => !approvedCapabilities.has(capability)
	)
	if (missingCapabilities.length > 0) {
		throw new Error("Room image pack state capabilities are not approved: " + missingCapabilities.join(", "))
	}

	// Deliberately omit room_ids: Element resolves the request against the
	// currently viewed room. Supplying room_ids would require timeline access.
	const eventBatches = await Promise.all(ROOM_IMAGE_PACK_EVENT_TYPES.map(async type => {
		const response = await requestWidgetAction("org.matrix.msc2876.read_events", {
			type,
			state_key: true,
		})
		const events = Array.isArray(response.events) ? response.events : []
		log("Element returned current room state events", {
			type,
			eventCount: events.length,
			roomIds: [...new Set(events.map(event => event?.room_id).filter(Boolean))],
		})
		return events
	}))

	const events = eventBatches.flat()
	const packs = replaceRoomImagePackEvents(events)
	log("Fresh room image pack snapshot loaded", {
		roomId: getWidgetRoomId() || events.find(event => event?.room_id)?.room_id || null,
		eventCount: events.length,
		packCount: packs.length,
		stickerCount: packs.reduce((total, pack) => total + pack.stickers.length, 0),
		titles: packs.map(pack => pack.title),
	})
	return packs
}

log("Widget API module loaded", {
	path: window.location.pathname,
	roomId: getWidgetRoomId(),
	mode: supportsRoomImagePacks ? "desktop-room-packs" : "mobile-legacy",
	supportedVersions: SUPPORTED_VERSIONS,
})

window.addEventListener("message", event => {
	// Element Web sends messages from window.parent. The classic mobile
	// clients may expose a different MessageEvent.source, as in the original
	// Maunium implementation, so retain the permissive legacy check there.
	if (!window.parent || !event.data || (!isMobileClient && event.source !== window.parent)) {
		return
	}

	const request = event.data

	// Responses to widget-to-client requests use the same "fromWidget"
	// direction as the original request. Resolve them before processing
	// ordinary client-to-widget actions.
	if (request.api === "fromWidget" && request.response && request.requestId) {
		const pending = pendingWidgetRequests.get(request.requestId)
		if (!pending || request.widgetId !== widgetId || request.action !== pending.action) {
			return
		}
		pendingWidgetRequests.delete(request.requestId)
		clearTimeout(pending.timeoutId)
		if (request.response.error) {
			const message = request.response.error.message || "Element rejected " + request.action
			warn("Element rejected room state request", {
				action: request.action,
				requestId: request.requestId,
				error: request.response.error,
			})
			pending.reject(new Error(message))
		} else {
			pending.resolve(request.response)
		}
		return
	}

	if (!request.requestId || !request.widgetId || !request.action || request.api !== "toWidget") {
		return
	}
	log("Received Element Widget API request", {
		action: request.action,
		requestId: request.requestId,
		origin: event.origin,
	})

	if (widgetId && widgetId !== request.widgetId) {
		warn("Ignoring message for a different widget", {
			expectedWidgetId: widgetId,
			receivedWidgetId: request.widgetId,
			action: request.action,
		})
		return
	}

	if (!widgetId) {
		widgetId = request.widgetId
		log("Connected to parent widget", {
			widgetId,
			parentOrigin: event.origin,
		})
	}

	let response
	switch (request.action) {
		case "visibility":
			response = {}
			break

		case "capabilities":
			log("Element requested widget capabilities", REQUESTED_CAPABILITIES)
			response = {capabilities: REQUESTED_CAPABILITIES}
			break

		case "notify_capabilities": {
			const data = request.data || {}
			const requested = Array.isArray(data.requested) ? data.requested : []
			const approved = Array.isArray(data.approved) ? data.approved : []
			approvedCapabilities = new Set(approved)
			const missing = REQUESTED_CAPABILITIES.filter(capability => !approvedCapabilities.has(capability))
			log("Element reported approved capabilities", {
				requested,
				approved,
				missing,
			})
			log("Acknowledging notify_capabilities", {
				requestId: request.requestId,
				approvedCount: approved.length,
			})
			if (missing.length > 0) {
				warn("Some requested capabilities were not approved", missing)
			}
			response = {}
			break
		}

		case "supported_api_versions":
			log("Element requested supported API versions", {
				supported_versions: SUPPORTED_VERSIONS,
				supportsUpdateState: SUPPORTED_VERSIONS.includes(
					"org.matrix.msc2762_update_state"
				),
			})
			response = {supported_versions: SUPPORTED_VERSIONS}
			break

		case "update_state": {
			const events = request.data?.state
			log("Received update_state", summarizeEvents(events))
			if (!Array.isArray(events) || events.length === 0) {
				warn("update_state contained no state events")
			}
			if (supportsRoomImagePacks) {
				updateRoomImagePackEvents(events || [])
			}
			response = {}
			break
		}

		case "send_event": {
			const stateEvent = request.data?.event || request.data
			log("Received send_event", {
				type: stateEvent?.type,
				roomId: stateEvent?.room_id,
				stateKey: stateEvent?.state_key,
			})
			if (supportsRoomImagePacks) {
				updateRoomImagePackEvents([stateEvent])
			}
			response = {}
			break
		}

		case "theme_change": {
			const theme = request.data?.name || request.data?.theme
			log("Element changed widget theme", theme)
			window.dispatchEvent(new CustomEvent("maunium-widget-theme-change", {detail: theme}))
			response = {}
			break
		}

		case "language_change":
			log("Element changed widget language", request.data?.language || request.data?.name || "unknown")
			response = {}
			break

		default:
			warn("Unsupported Widget API action", {
				action: request.action,
				requestId: request.requestId,
			})
			response = {error: {message: "Action not supported"}}
			break
	}

	replyToWidgetRequest(event, request, response)

	if (
		request.action === "notify_capabilities" &&
		hasRoomImagePackCapabilities() &&
		!roomStateCapabilitiesReadyNotified
	) {
		roomStateCapabilitiesReadyNotified = true
		log("Room image pack state capabilities are ready")
		window.dispatchEvent(new CustomEvent("maunium-room-image-pack-capabilities-ready"))
	}

	// MSC2974 capabilities are requested separately from the legacy m.sticker
	// capability. Do this automatically after the initial Widget API handshake.
	if (request.action === "capabilities") {
		requestRoomStateCapabilities(event.origin)
	}
})

export function sendSticker(content) {
	// Desktop must complete the Widget API handshake before sending. Mobile
	// keeps the original Maunium behavior and lets the host handle the message.
	if (!widgetId && !isMobileClient) {
		warn("Cannot send sticker before the widget handshake has completed")
		return
	}

	const data = {
		content: {...content},
		// name is for Element Web (and also the spec)
		// Element Android uses content -> body as the name
		name: content.body,
	}
	// Custom field that stores the ID even for non-telegram stickers
	delete data.content.id

	const widgetData = {
		...data,
		description: content.body,
		file: content.filename || (content.id + ".png"),
	}
	delete widgetData.content.filename
	delete widgetData.content["net.maunium.telegram.sticker"]

	log("Sending sticker to Element", {body: content.body, mxc: content.url})
	window.parent.postMessage({
		api: "fromWidget",
		action: "m.sticker",
		requestId: "sticker-" + Date.now(),
		widgetId,
		data,
		widgetData,
	}, "*")
}
