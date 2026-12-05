// maunium-stickerpicker - Matrix room image pack support.
// Copyright (C) 2026
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.

const IMAGE_PACK_EVENT_TYPES = new Set([
	"m.room.image_pack",
	"im.ponies.room_emotes",
])

const roomStates = new Map()
const listeners = new Set()
let currentRoomId = null

const safeID = value => encodeURIComponent(String(value ?? "")).replace(/%/g, "_")

export function getWidgetRoomId() {
	if (typeof window === "undefined") {
		return null
	}
	const params = new URLSearchParams(window.location.search)
	return params.get("roomId") || params.get("room_id") || params.get("room") || null
}

function getImageExtension(mimetype) {
	const extensions = {
		"image/apng": "apng",
		"image/gif": "gif",
		"image/jpeg": "jpg",
		"image/png": "png",
		"image/svg+xml": "svg",
		"image/webp": "webp",
	}
	return extensions[mimetype] || "png"
}

/**
 * Convert MSC2545 and legacy im.ponies.room_emotes state events into the
 * pack shape already consumed by the Maunium sticker picker.
 */
export function parseRoomImagePacks(stateEvents, roomId = null) {
	if (!Array.isArray(stateEvents)) {
		return []
	}

	const packs = []
	for (const event of stateEvents) {
		if (!IMAGE_PACK_EVENT_TYPES.has(event?.type) || !event.content || typeof event.content !== "object") {
			continue
		}
		if (roomId && event.room_id && event.room_id !== roomId) {
			continue
		}

		const images = event.content.images
		if (!images || typeof images !== "object" || Array.isArray(images)) {
			continue
		}

		const packInfo = event.content.pack && typeof event.content.pack === "object"
			? event.content.pack
			: {}
		const usage = Array.isArray(packInfo.usage) ? packInfo.usage : []
		// MSC2545 packs explicitly marked as emoticons are intended for an emoji
		// picker, not this sticker picker. Legacy room_emotes remain supported.
		if (event.type === "m.room.image_pack" && usage.length > 0 && !usage.includes("sticker")) {
			continue
		}

		const stateKey = event.state_key ?? ""
		const sourceRoomId = event.room_id || roomId || "unknown-room"
		const packKey = [sourceRoomId, event.type, stateKey].join("|")
		const stickers = []

		for (const [shortcode, image] of Object.entries(images)) {
			if (!image || typeof image !== "object" ||
				typeof image.url !== "string" || !image.url.startsWith("mxc://")) {
				continue
			}

			const info = image.info && typeof image.info === "object" ? { ...image.info } : {}
			if (typeof info.mimetype === "string" && !info.mimetype.startsWith("image/")) {
				// Non-image payloads such as Lottie are intentionally not handled
				// in this first implementation.
				continue
			}

			stickers.push({
				id: "matrix-room-sticker-" + safeID(packKey + "|" + shortcode),
				body: typeof image.body === "string" && image.body.length > 0 ? image.body : shortcode,
				url: image.url,
				info,
				filename: safeID(shortcode) + "." + getImageExtension(info.mimetype),
			})
		}

		if (stickers.length === 0) {
			continue
		}

		packs.push({
			id: "matrix-room-pack-" + safeID(packKey),
			title: typeof packInfo.display_name === "string" && packInfo.display_name
				? packInfo.display_name
				: (stateKey || "Room stickers"),
			source: "matrix-room",
			roomId: sourceRoomId,
			stateKey,
			eventType: event.type,
			usage,
			attribution: packInfo.attribution || null,
			avatarUrl: packInfo.avatar_url || null,
			stickers,
		})
	}

	return packs
}

function getCurrentRoomImagePacks() {
	const roomId = getWidgetRoomId() || currentRoomId
	if (!roomId) {
		return []
	}
	const state = roomStates.get(roomId)
	return parseRoomImagePacks(state ? Array.from(state.values()) : [], roomId)
}

function notifyListeners() {
	const packs = getCurrentRoomImagePacks()
	for (const listener of Array.from(listeners)) {
		try {
			listener(packs)
		} catch (error) {
			console.error("Failed to update room image packs", error)
		}
	}
}

/**
 * Merge state events delivered by MSC2762 update_state (or legacy send_event)
 * into a per-room cache. State events are keyed by event type and state key so
 * updates replace older versions of the same pack without duplicating it.
 */
export function updateRoomImagePackEvents(events) {
	if (!Array.isArray(events)) {
		return
	}

	let lastRoomId = null
	let changed = false
	for (const event of events) {
		if (!IMAGE_PACK_EVENT_TYPES.has(event?.type) || typeof event.state_key !== "string") {
			continue
		}
		const roomId = event.room_id || getWidgetRoomId()
		if (!roomId) {
			continue
		}

		lastRoomId = roomId
		let state = roomStates.get(roomId)
		if (!state) {
			state = new Map()
			roomStates.set(roomId, state)
		}
		state.set(event.type + "|" + event.state_key, { ...event, room_id: roomId })
		changed = true
	}

	const requestedRoomId = getWidgetRoomId()
	if (requestedRoomId) {
		currentRoomId = requestedRoomId
	} else if (lastRoomId) {
		currentRoomId = lastRoomId
	}

	if (changed || requestedRoomId) {
		notifyListeners()
	}
}

export function getRoomImagePacks() {
	return getCurrentRoomImagePacks()
}

export function subscribeRoomImagePacks(listener) {
	if (typeof listener !== "function") {
		return () => {}
	}
	listeners.add(listener)
	listener(getCurrentRoomImagePacks())
	return () => listeners.delete(listener)
}
