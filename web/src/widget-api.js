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

import {updateRoomImagePackEvents} from "./image-packs.js?v=1"

let widgetId = null
const SUPPORTED_VERSIONS = [
	"0.0.1",
	"0.0.2",
	"org.matrix.msc2762",
	"org.matrix.msc2762_update_state",
]

window.onmessage = event => {
	if (!window.parent || !event.data) return
	const request = event.data
	if (!request.requestId || !request.widgetId || !request.action || request.api !== "toWidget") return
	if (widgetId && widgetId !== request.widgetId) return
	widgetId ||= request.widgetId

	let response
	if (request.action === "visibility") {
		response = {}
	} else if (request.action === "capabilities") {
		response = {capabilities: ["m.sticker"]}
	} else if (request.action === "supported_api_versions") {
		response = {supported_versions: SUPPORTED_VERSIONS}
	} else if (request.action === "update_state") {
		updateRoomImagePackEvents(request.data?.state || [])
		response = {}
	} else if (request.action === "send_event") {
		const data = request.data || {}
		updateRoomImagePackEvents([data.event || data])
		response = {}
	} else {
		response = {error: {message: "Action not supported"}}
	}
	window.parent.postMessage({...request, response}, event.origin)
}

export function sendSticker(content) {
	const data = {
		content: {...content},
		// `name` is for Element Web (and also the spec)
		// Element Android uses content -> body as the name
		name: content.body,
	}
	delete data.content.id

	const widgetData = {
		...data,
		description: content.body,
		file: content.filename ?? `${content.id}.png`,
	}
	delete widgetData.content.filename
	delete widgetData.content["net.maunium.telegram.sticker"]

	window.parent.postMessage({
		api: "fromWidget",
		action: "m.sticker",
		requestId: `sticker-${Date.now()}`,
		widgetId,
		data,
		widgetData,
	}, "*")
}
