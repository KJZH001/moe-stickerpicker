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

import {updateRoomImagePackEvents} from "./image-packs.js?v=4"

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

const SUPPORTED_VERSIONS = [
	"0.0.1",
	"0.0.2",
	"org.matrix.msc2762",
	"org.matrix.msc2762_update_state",
]

let widgetId = null
let approvedCapabilities = new Set()
let roomStateCapabilityRequestSent = false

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

log("Widget API module loaded", {
	path: window.location.pathname,
	roomId: new URLSearchParams(window.location.search).get("roomId") || null,
	mode: supportsRoomImagePacks ? "desktop-room-packs" : "mobile-legacy",
})

window.addEventListener("message", event => {
	// Element Web sends messages from window.parent. The classic mobile
	// clients may expose a different MessageEvent.source, as in the original
	// Maunium implementation, so retain the permissive legacy check there.
	if (!window.parent || !event.data || (!isMobileClient && event.source !== window.parent)) {
		return
	}

	const request = event.data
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
