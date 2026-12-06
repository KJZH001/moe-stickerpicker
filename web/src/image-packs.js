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

const LOG_PREFIX = "[RoomImagePack]"
const log = (...args) => console.info(LOG_PREFIX, ...args)
const warn = (...args) => console.warn(LOG_PREFIX, ...args)

const roomStates = new Map()
const listeners = new Set()
let currentRoomId = null
let warnedMissingRoomId = false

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
 *
 * If both event types use the same room and state key, the stable event wins.
 * A malformed/redacted stable event does not hide a usable legacy event.
 */
export function parseRoomImagePacks(stateEvents, roomId = null) {
	if (!Array.isArray(stateEvents)) {
		warn("Cannot parse room image packs: state events is not an array")
		return []
	}

	log("Parsing room state events", {
		roomId,
		eventCount: stateEvents.length,
		eventTypes: [...new Set(stateEvents.map(event => event?.type).filter(Boolean))],
	})

	const orderedEvents = stateEvents
		.filter(event => IMAGE_PACK_EVENT_TYPES.has(event?.type))
		.sort((a, b) => {
			if (a.type === b.type) return 0
			return a.type === "m.room.image_pack" ? -1 : 1
		})

	const seenPackKeys = new Set()
	const packs = []

	for (const event of orderedEvents) {
		if (typeof event.state_key !== "string") {
			warn("Ignoring image pack event without a string state_key", {
				type: event.type,
				roomId: event.room_id,
			})
			continue
		}

		if (!event.content || typeof event.content !== "object" || Array.isArray(event.content)) {
			warn("Ignoring image pack event with invalid content", {
				type: event.type,
				stateKey: event.state_key,
			})
			continue
		}

		if (roomId && event.room_id && event.room_id !== roomId) {
			log("Ignoring image pack from a different room", {
				expectedRoomId: roomId,
				eventRoomId: event.room_id,
				stateKey: event.state_key,
			})
			continue
		}

		const sourceRoomId = event.room_id || roomId || "unknown-room"
		const stateKey = event.state_key
		const packKey = sourceRoomId + "|" + stateKey
		if (seenPackKeys.has(packKey)) {
			log("Skipping duplicate legacy/stable image pack", {
				roomId: sourceRoomId,
				stateKey,
				type: event.type,
			})
			continue
		}

		const images = event.content.images
		if (!images || typeof images !== "object" || Array.isArray(images)) {
			warn("Image pack has no valid content.images object", {
				type: event.type,
				roomId: sourceRoomId,
				stateKey,
				contentKeys: Object.keys(event.content),
			})
			continue
		}

		const packInfo = event.content.pack && typeof event.content.pack === "object"
			? event.content.pack
			: {}
		const usage = Array.isArray(packInfo.usage) ? packInfo.usage : []

		// An absent or empty usage list means the pack can be used for both
		// stickers and emoticons. Otherwise it must explicitly include sticker.
		if (usage.length > 0 && !usage.includes("sticker")) {
			log("Skipping image pack not marked for sticker use", {
				roomId: sourceRoomId,
				stateKey,
				type: event.type,
				usage,
			})
			continue
		}

		const stickers = []
		let invalidImageCount = 0
		let unsupportedImageCount = 0

		for (const [shortcode, image] of Object.entries(images)) {
			if (!image || typeof image !== "object" ||
				typeof image.url !== "string" || !image.url.startsWith("mxc://")) {
				invalidImageCount++
				continue
			}

			const info = image.info && typeof image.info === "object" && !Array.isArray(image.info)
				? {...image.info}
				: {}
			if (typeof info.mimetype === "string" && !info.mimetype.startsWith("image/")) {
				// Non-image payloads such as Lottie are intentionally not handled
				// in this first implementation.
				unsupportedImageCount++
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
			warn("Image pack produced no supported stickers", {
				roomId: sourceRoomId,
				stateKey,
				type: event.type,
				imageCount: Object.keys(images).length,
				invalidImageCount,
				unsupportedImageCount,
			})
			continue
		}

		seenPackKeys.add(packKey)
		const pack = {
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
		}
		packs.push(pack)
		log("Parsed room image pack", {
			title: pack.title,
			roomId: sourceRoomId,
			stateKey,
			eventType: event.type,
			stickerCount: stickers.length,
			usage,
			invalidImageCount,
			unsupportedImageCount,
		})
	}

	log("Finished parsing room image packs", {
		roomId,
		packCount: packs.length,
		stickerCount: packs.reduce((total, pack) => total + pack.stickers.length, 0),
	})
	return packs
}

function getCurrentRoomImagePacks() {
	const roomId = getWidgetRoomId() || currentRoomId
	if (!roomId) {
		if (!warnedMissingRoomId) {
			log("No room ID is present in the widget URL; waiting for Element to deliver room state events with room_id")
			warnedMissingRoomId = true
		}
		return []
	}
	const state = roomStates.get(roomId)
	return parseRoomImagePacks(state ? Array.from(state.values()) : [], roomId)
}

function notifyListeners() {
	const roomId = getWidgetRoomId() || currentRoomId
	const packs = getCurrentRoomImagePacks()
	log("Notifying picker UI", {
		roomId,
		listenerCount: listeners.size,
		packCount: packs.length,
		stickerCount: packs.reduce((total, pack) => total + pack.stickers.length, 0),
	})
	for (const listener of Array.from(listeners)) {
		try {
			listener(packs)
		} catch (error) {
			console.error(LOG_PREFIX, "Failed to update room image packs", error)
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
		warn("Received invalid state event payload", events)
		return
	}

	log("Processing incoming state event batch", {
		eventCount: events.length,
		eventTypes: [...new Set(events.map(event => event?.type).filter(Boolean))],
		roomIds: [...new Set(events.map(event => event?.room_id).filter(Boolean))],
	})

	let lastRoomId = null
	let changed = false
	for (const event of events) {
		if (!IMAGE_PACK_EVENT_TYPES.has(event?.type)) {
			continue
		}
		if (typeof event.state_key !== "string") {
			warn("Ignoring room image pack event without state_key", {
				type: event.type,
				roomId: event.room_id,
			})
			continue
		}

		const roomId = event.room_id || getWidgetRoomId()
		if (!roomId) {
			warn("Cannot associate room image pack event with a room", {
				type: event.type,
				stateKey: event.state_key,
			})
			continue
		}

		lastRoomId = roomId
		let state = roomStates.get(roomId)
		if (!state) {
			state = new Map()
			roomStates.set(roomId, state)
		}
		state.set(event.type + "|" + event.state_key, {...event, room_id: roomId})
		changed = true
		log("Cached room image pack state event", {
			type: event.type,
			roomId,
			stateKey: event.state_key,
			hasImages: !!event.content?.images,
			imageCount: event.content?.images && typeof event.content.images === "object"
				? Object.keys(event.content.images).length
				: 0,
		})
	}

	const requestedRoomId = getWidgetRoomId()
	if (requestedRoomId) {
		currentRoomId = requestedRoomId
	} else if (lastRoomId) {
		currentRoomId = lastRoomId
	}

	if (changed || requestedRoomId) {
		log("Room image pack state cache updated", {
			currentRoomId,
			cachedRoomCount: roomStates.size,
			currentRoomEventCount: currentRoomId ? (roomStates.get(currentRoomId)?.size || 0) : 0,
		})
		notifyListeners()
	} else {
		log("No room image pack events in this update")
	}
}

/**
 * Replace the cached image-pack state for one room with a fresh snapshot
 * returned by the Widget API read_events action.
 */
export function replaceRoomImagePackEvents(events, roomId = null) {
	if (!Array.isArray(events)) {
		warn("Cannot replace room image packs: state events is not an array")
		return getCurrentRoomImagePacks()
	}

	const eventRoomId = events.find(event => typeof event?.room_id === "string")?.room_id
	const targetRoomId = roomId || eventRoomId || getWidgetRoomId() || currentRoomId
	if (!targetRoomId) {
		warn("Cannot replace room image packs: no current room ID is available", {
			eventCount: events.length,
		})
		return []
	}

	let state = roomStates.get(targetRoomId)
	if (!state) {
		state = new Map()
	}

	for (const [key, event] of state.entries()) {
		if (IMAGE_PACK_EVENT_TYPES.has(event?.type)) {
			state.delete(key)
		}
	}

	let acceptedEventCount = 0
	for (const event of events) {
		if (!IMAGE_PACK_EVENT_TYPES.has(event?.type)) continue
		if (typeof event.state_key !== "string") {
			warn("Ignoring refreshed image pack event without a string state_key", {
				type: event.type,
				roomId: event.room_id,
			})
			continue
		}
		if (event.room_id && event.room_id !== targetRoomId) {
			warn("Ignoring refreshed image pack event from a different room", {
				expectedRoomId: targetRoomId,
				eventRoomId: event.room_id,
				stateKey: event.state_key,
			})
			continue
		}

		state.set(event.type + "|" + event.state_key, {...event, room_id: targetRoomId})
		acceptedEventCount++
	}

	roomStates.set(targetRoomId, state)
	currentRoomId = targetRoomId
	log("Replaced room image pack state with fresh snapshot", {
		roomId: targetRoomId,
		receivedEventCount: events.length,
		acceptedEventCount,
		cachedEventCount: state.size,
	})
	notifyListeners()
	return getCurrentRoomImagePacks()
}

export function getRoomImagePacks() {
	return getCurrentRoomImagePacks()
}

export function subscribeRoomImagePacks(listener) {
	if (typeof listener !== "function") {
		return () => {}
	}
	listeners.add(listener)
	log("Picker subscribed to room image packs", {listenerCount: listeners.size})
	listener(getCurrentRoomImagePacks())
	return () => {
		listeners.delete(listener)
		log("Picker unsubscribed from room image packs", {listenerCount: listeners.size})
	}
}

log("Image pack module loaded", {
	path: window.location.pathname,
	queryRoomId: getWidgetRoomId(),
	supportedEventTypes: [...IMAGE_PACK_EVENT_TYPES],
})
