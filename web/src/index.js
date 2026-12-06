// maunium-stickerpicker - A fast and simple Matrix sticker picker widget.
// Copyright (C) 2020 Tulir Asokan
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.
import {html, render, Component} from "../lib/htm/preact.js"
import {Spinner} from "./spinner.js"
import {SearchBox} from "./search-box.js"
import {giphyIsEnabled, GiphySearchTab, setGiphyAPIKey} from "./giphy.js?v=3"
import * as widgetAPI from "./widget-api.js?v=7"
import * as frequent from "./frequently-used.js"
import {subscribeRoomImagePacks} from "./image-packs.js?v=5"

// The base URL for fetching packs. The app will first fetch ${PACK_BASE_URL}/index.json,
// then ${PACK_BASE_URL}/${packFile} for each packFile in the packs object of the index.json file.
const PACKS_BASE_URL = "packs"

let INDEX = `${PACKS_BASE_URL}/index.json`
const params = new URLSearchParams(document.location.search)
if (params.has('config')) {
	INDEX = params.get("config")
}
// This is updated from packs/index.json
let HOMESERVER_URL = "https://matrix-client.matrix.org"
// let HOMESERVER_URL_PROXY = "https://matrix-sticker.moeworld.top"
let HOMESERVER_URL_CDN = "https://project.moeworld.tech"

// 适用于v1和v2
/*
// 检测是否是 Android 的 Element 客户端
const isAndroidElement = navigator.userAgent.match(/Android/)

// 根据设备类型选择 URL
const makeThumbnailURL = mxc => {
  const baseURL = isAndroidElement ? HOMESERVER_URL_PROXY : HOMESERVER_URL
  return `${baseURL}/_matrix/media/v3/thumbnail/${mxc.slice(6)}?height=128&width=128&method=scale`
};

// 原始的URL
// const makeThumbnailURL = mxc => `${HOMESERVER_URL}/_matrix/media/v3/thumbnail/${mxc.slice(6)}?height=128&width=128&method=scale`

//适用于v3，我们代理了所有的贴纸请求，所以不用分设备了
const makeThumbnailURL = mxc => `${HOMESERVER_URL_PROXY}/_matrix/media/v3/thumbnail/${mxc.slice(6)}?height=128&width=128&method=scale`
*/

// Own sticker packs are served from the public CDN. Room-shared stickers
// may belong to remote homeservers, so fetch them through our Synapse media
// repository instead of assuming they have been copied to the CDN.
const isMatrixRoomSticker = stickerID =>
	typeof stickerID === "string" && stickerID.startsWith("matrix-room-sticker-")

const makeThumbnailURL = (mxc, stickerID = null) => {
	if (typeof mxc !== "string" || !mxc.startsWith("mxc://")) {
		return ""
	}
	const mediaPath = mxc.slice(6)
	if (isMatrixRoomSticker(stickerID)) {
		const homeserver = HOMESERVER_URL.replace(/\/+$/, "")
		return `${homeserver}/_matrix/media/v3/thumbnail/${mediaPath}?height=128&width=128&method=scale`
	}
	return `${HOMESERVER_URL_CDN}/matrix-sticker/media/${mediaPath}`
}

// 需要检测 iOS WebKit 因为它有一个与滚动非固定 div 相关的 bug
// 这个也用于修复 Element iOS 中的滚动到页面某部分的问题
const isMobileSafari = navigator.userAgent.match(/(iPod|iPhone|iPad)/) && navigator.userAgent.match(/AppleWebKit/)



const supportedThemes = ["light", "dark", "black"]

const logRoomPackImageError = (event, pack, sticker) => {
	if (pack?.source !== "matrix-room" && !isMatrixRoomSticker(sticker?.id)) return
	console.warn("[RoomImagePack] Failed to load room sticker image", {
		packTitle: pack?.title,
		roomId: pack?.roomId,
		stateKey: pack?.stateKey,
		stickerId: sticker?.id,
		mxc: sticker?.url,
		requestUrl: event.currentTarget?.src || event.currentTarget?.getAttribute("data-src"),
	})
}

const defaultState = {
	packs: [],
	filtering: {
		searchTerm: "",
		packs: [],
	},
}

class App extends Component {
	constructor(props) {
		super(props)
		this.defaultTheme = params.get("theme")
		this.state = {
			viewingGifs: false,
			packs: defaultState.packs,
			loading: true,
			error: null,
			stickersPerRow: parseInt(localStorage.mauStickersPerRow || "4"),
			theme: localStorage.mauStickerThemeOverride || this.defaultTheme,
			frequentlyUsed: {
				id: "frequently-used",
				title: "Frequently used",
				stickerIDs: frequent.get(),
				stickers: [],
			},
			filtering: defaultState.filtering,
		}
		if (!supportedThemes.includes(this.state.theme)) {
			this.state.theme = "light"
		}
		if (!supportedThemes.includes(this.defaultTheme)) {
			this.defaultTheme = "light"
		}
		this.stickersByID = new Map(JSON.parse(localStorage.mauFrequentlyUsedStickerCache || "[]"))
		this.state.frequentlyUsed.stickers = this._getStickersByID(this.state.frequentlyUsed.stickerIDs)
		this.basePacks = []
		this.roomImagePacks = []
		this.unsubscribeRoomImagePacks = null
		this.imageObserver = null
		this.packListRef = null
		this.navRef = null
		this.searchStickers = this.searchStickers.bind(this)
		this.sendSticker = this.sendSticker.bind(this)
		this.navScroll = this.navScroll.bind(this)
		this.reloadPacks = this.reloadPacks.bind(this)
		this.onRoomImagePackCapabilitiesReady = () => {
			void this.refreshRoomImagePacks("capabilities-ready")
		}
		this.onWidgetThemeChange = event => {
			const theme = event.detail
			if (!supportedThemes.includes(theme)) {
				console.warn("[RoomImagePack] Ignoring unsupported Element theme", theme)
				return
			}
			if (localStorage.mauStickerThemeOverride) {
				console.info("[RoomImagePack] Keeping local theme override instead of Element theme", theme)
				return
			}
			this.defaultTheme = theme
			this.setState({theme})
			console.info("[RoomImagePack] Applied Element theme", theme)
		}
		this.observeSectionIntersections = this.observeSectionIntersections.bind(this)
		this.observeImageIntersections = this.observeImageIntersections.bind(this)
	}

	_getStickersByID(ids) {
		return ids.map(id => this.stickersByID.get(id)).filter(sticker => !!sticker)
	}

	updateFrequentlyUsed() {
		const stickerIDs = frequent.get()
		const stickers = this._getStickersByID(stickerIDs)
		this.setState({
			frequentlyUsed: {
				...this.state.frequentlyUsed,
				stickerIDs,
				stickers,
			},
		})
		localStorage.mauFrequentlyUsedStickerCache = JSON.stringify(stickers.map(sticker => [sticker.id, sticker]))
	}

	searchStickers(e) {
		const sanitizeString = s => s.toLowerCase().trim()
		const searchTerm = sanitizeString(e.target.value)

		const allPacks = [this.state.frequentlyUsed, ...this.state.packs]
		const packsWithFilteredStickers = allPacks.map(pack => ({
			...pack,
			stickers: pack.stickers.filter(sticker =>
				sanitizeString(sticker.body).includes(searchTerm) ||
				sanitizeString(sticker.id).includes(searchTerm)
			),
		}))

		this.setState({
			filtering: {
				...this.state.filtering,
				searchTerm,
				packs: packsWithFilteredStickers.filter(({stickers}) => !!stickers.length),
			},
		})
	}

	setStickersPerRow(val) {
		localStorage.mauStickersPerRow = val
		document.documentElement.style.setProperty("--stickers-per-row", localStorage.mauStickersPerRow)
		this.setState({
			stickersPerRow: val,
		})
		this.packListRef.scrollTop = this.packListRef.scrollHeight
	}

	setTheme(theme) {
		if (theme === "default") {
			delete localStorage.mauStickerThemeOverride
			this.setState({theme: this.defaultTheme})
		} else {
			localStorage.mauStickerThemeOverride = theme
			this.setState({theme: theme})
		}
	}

	async refreshRoomImagePacks(reason = "manual") {
		if (!widgetAPI.supportsRoomImagePacks) {
			return []
		}
		try {
			const packs = await widgetAPI.reloadRoomImagePacks()
			this.roomImagePacks = packs
			for (const pack of packs) {
				for (const sticker of pack.stickers) {
					this.stickersByID.set(sticker.id, sticker)
				}
			}
			console.info("[RoomImagePack] Fresh room image pack state applied to picker", {
				reason,
				packCount: packs.length,
				stickerCount: packs.reduce((total, pack) => total + pack.stickers.length, 0),
				titles: packs.map(pack => pack.title),
			})
			this.setState({packs: [...this.basePacks, ...packs]})
			return packs
		} catch (error) {
			console.error("[RoomImagePack] Failed to fetch current room image packs from Element", {
				reason,
				error,
			})
			return null
		}
	}

	async reloadPacks() {
		this.imageObserver?.disconnect()
		this.sectionObserver?.disconnect()
		this.basePacks = []
		this.setState({
			packs: [...this.roomImagePacks],
			loading: true,
			error: null,
			filtering: defaultState.filtering,
		})

		// Fetch a new snapshot from the currently viewed room, then refresh
		// the self-hosted packs from the CDN.
		if (widgetAPI.supportsRoomImagePacks) {
			await this.refreshRoomImagePacks("manual-reload")
		}
		this._loadPacks(true)
	}

	_loadPacks(disableCache = false) {
		const cache = disableCache ? "no-cache" : undefined
		fetch(INDEX, {cache}).then(async indexRes => {
			if (indexRes.status >= 400) {
				this.setState({
					loading: false,
					error: indexRes.status !== 404 ? indexRes.statusText : null,
				})
				return
			}
			const indexData = await indexRes.json()
			HOMESERVER_URL = indexData.homeserver_url || HOMESERVER_URL
			if (indexData.giphy_api_key !== undefined) {
				setGiphyAPIKey(indexData.giphy_api_key, indexData.giphy_mxc_prefix)
			}
			// TODO only load pack metadata when scrolled into view?
			for (const packFile of indexData.packs) {
				let packRes
				if (packFile.startsWith("https://") || packFile.startsWith("http://")) {
					packRes = await fetch(packFile, {cache})
				} else {
					packRes = await fetch(`${PACKS_BASE_URL}/${packFile}`, {cache})
				}
				const packData = await packRes.json()
				for (const sticker of packData.stickers) {
					this.stickersByID.set(sticker.id, sticker)
				}
				this.basePacks.push(packData)
				this.setState({
					packs: [...this.basePacks, ...this.roomImagePacks],
					loading: false,
				})
			}
			this.setState({
				packs: [...this.basePacks, ...this.roomImagePacks],
				loading: false,
			})
			this.updateFrequentlyUsed()
		}, error => this.setState({loading: false, error}))
	}

	componentDidMount() {
		window.addEventListener("maunium-widget-theme-change", this.onWidgetThemeChange)
		console.info("[RoomImagePack] Sticker picker UI mounted", {
			mode: widgetAPI.supportsRoomImagePacks ? "desktop-room-packs" : "mobile-legacy",
		})
		if (widgetAPI.supportsRoomImagePacks) {
			window.addEventListener(
				"maunium-room-image-pack-capabilities-ready",
				this.onRoomImagePackCapabilitiesReady
			)
			this.unsubscribeRoomImagePacks = subscribeRoomImagePacks(packs => {
				this.roomImagePacks = packs
				for (const pack of packs) {
					for (const sticker of pack.stickers) {
						this.stickersByID.set(sticker.id, sticker)
					}
				}
				console.info("[RoomImagePack] UI received room image packs", {
					packCount: packs.length,
					stickerCount: packs.reduce((total, pack) => total + pack.stickers.length, 0),
					titles: packs.map(pack => pack.title),
				})
				this.setState({packs: [...this.basePacks, ...packs]})
			})
		} else {
			this.roomImagePacks = []
			console.info("[RoomImagePack] Room image packs disabled on mobile; using the original hosted-pack picker")
		}
		document.documentElement.style.setProperty("--stickers-per-row", this.state.stickersPerRow.toString())
		this._loadPacks()
		this.imageObserver = new IntersectionObserver(this.observeImageIntersections, {
			rootMargin: "100px",
		})
		this.sectionObserver = new IntersectionObserver(this.observeSectionIntersections)

		// The capability notification can arrive before or after the UI mounts.
		// Check the current approval state as well as listening for the event.
		if (widgetAPI.hasRoomImagePackCapabilities()) {
			void this.refreshRoomImagePacks("initial-load")
		}
	}

	observeImageIntersections(intersections) {
		for (const entry of intersections) {
			const img = entry.target.children.item(0)
			if (entry.isIntersecting) {
				img.setAttribute("src", img.getAttribute("data-src"))
				img.classList.add("visible")
			} else {
				img.removeAttribute("src")
				img.classList.remove("visible")
			}
		}
	}

	observeSectionIntersections(intersections) {
		const navWidth = this.navRef.getBoundingClientRect().width
		let minX = 0, maxX = navWidth
		let minXElem = null
		let maxXElem = null
		for (const entry of intersections) {
			const packID = entry.target.getAttribute("data-pack-id")
			if (!packID) {
				continue
			}
			const navElement = document.getElementById(`nav-${packID}`)
			if (entry.isIntersecting) {
				navElement.classList.add("visible")
				const bb = navElement.getBoundingClientRect()
				if (bb.x < minX) {
					minX = bb.x
					minXElem = navElement
				} else if (bb.right > maxX) {
					maxX = bb.right
					maxXElem = navElement
				}
			} else {
				navElement.classList.remove("visible")
			}
		}
		if (minXElem !== null) {
			minXElem.scrollIntoView({inline: "start"})
		} else if (maxXElem !== null) {
			maxXElem.scrollIntoView({inline: "end"})
		}
	}

	componentDidUpdate() {
		if (this.packListRef === null) {
			return
		}
		for (const elem of this.packListRef.getElementsByClassName("sticker")) {
			this.imageObserver.observe(elem)
		}
		for (const elem of this.packListRef.children) {
			this.sectionObserver.observe(elem)
		}
	}

	componentWillUnmount() {
		window.removeEventListener("maunium-widget-theme-change", this.onWidgetThemeChange)
		window.removeEventListener(
			"maunium-room-image-pack-capabilities-ready",
			this.onRoomImagePackCapabilitiesReady
		)
		this.unsubscribeRoomImagePacks?.()
		this.imageObserver.disconnect()
		this.sectionObserver.disconnect()
	}

	sendSticker(evt) {
		const id = evt.currentTarget.getAttribute("data-sticker-id")
		const sticker = this.stickersByID.get(id) || this.state.packs.flatMap(pack => pack.stickers).find(item => item.id === id)
		if (!sticker) {
			console.error("Unable to find selected sticker", id)
			return
		}
		this.stickersByID.set(id, sticker)
		frequent.add(id)
		this.updateFrequentlyUsed()
		if (sticker.id.startsWith("matrix-room-sticker-")) {
			console.info("[RoomImagePack] Sending room sticker", {id: sticker.id, body: sticker.body, mxc: sticker.url})
		}
		widgetAPI.sendSticker(sticker)
	}

	navScroll(evt) {
		this.navRef.scrollLeft += evt.deltaY
	}

	render() {
		const theme = `theme-${this.state.theme}`
		const filterActive = !!this.state.filtering.searchTerm
		const packs = filterActive
			? this.state.filtering.packs
			: [this.state.frequentlyUsed, ...this.state.packs]

		if (this.state.loading) {
			return html`
				<main class="spinner ${theme}">
					<${Spinner} size=${80} green/>
				</main>
			`
		} else if (this.state.error) {
			return html`
				<main class="error ${theme}">
					<h1>Failed to load packs</h1>
					<p>${this.state.error}</p>
				</main>
			`
		} else if (this.state.packs.length === 0) {
			return html`
				<main class="empty ${theme}"><h1>No packs found 😿</h1></main>
			`
		}

		const onClickOverride = this.state.viewingGifs
			? (evt, packID) => {
				evt.preventDefault()
				this.setState({viewingGifs: false}, () => {
					scrollToSection(null, packID)
				})
			} : null
		const switchToGiphy = () => this.setState({viewingGifs: true, filtering: defaultState.filtering})

		return html`
			<main class="has-content ${theme}">
				<nav onWheel=${this.navScroll} ref=${elem => this.navRef = elem}>
					${giphyIsEnabled() && html`
						<${NavBarItem} pack=${{id: "giphy", title: "GIPHY"}} iconOverride="giphy" onClickOverride=${switchToGiphy} extraClass=${this.state.viewingGifs ? "visible" : ""}/>
					`}
					<${NavBarItem} pack=${this.state.frequentlyUsed} iconOverride="recent" onClickOverride=${onClickOverride}/>
					${this.state.packs.map(pack => html`<${NavBarItem} id=${pack.id} pack=${pack} onClickOverride=${onClickOverride}/>`)}
					<${NavBarItem} pack=${{id: "settings", title: "Settings"}} iconOverride="settings" onClickOverride=${onClickOverride}/>
				</nav>

				${this.state.viewingGifs ? html`
					<${GiphySearchTab}/>
				` : html`
					<${SearchBox} onInput=${this.searchStickers} value=${this.state.filtering.searchTerm ?? ""}/>
					<div class="pack-list ${isMobileSafari ? "ios-safari-hack" : ""}" ref=${(elem) => (this.packListRef = elem)}>
						${filterActive && packs.length === 0
							? html`<div class="search-empty"><h1>No stickers match your search</h1></div>`
							: null}
						${packs.map((pack) => html`<${Pack} id=${pack.id} pack=${pack} send=${this.sendSticker}/>`)}
						<${Settings} app=${this}/>
					</div>
				`}
			</main>`
	}
}

const Settings = ({app}) => html`
	<section class="stickerpack settings" id="pack-settings" data-pack-id="settings">
		<h1>Settings</h1>
		<div class="settings-list">
			<button onClick=${app.reloadPacks}>Reload</button>
			<div>
				<label for="stickers-per-row">Stickers per row: ${app.state.stickersPerRow}</label>
				<input type="range" min=2 max=10 id="stickers-per-row" id="stickers-per-row"
					value=${app.state.stickersPerRow}
					onInput=${evt => app.setStickersPerRow(evt.target.value)}/>
			</div>
			<div>
				<label for="theme">Theme: </label>
				<select name="theme" id="theme" onChange=${evt => app.setTheme(evt.target.value)}>
					<option value="default">Default</option>
					<option value="light">Light</option>
					<option value="dark">Dark</option>
					<option value="black">Black</option>
				</select>
			</div>
		</div>
	</section>
`

// By default we just let the browser handle scrolling to sections, but webviews on Element iOS
// open the link in the browser instead of just scrolling there, so we need to scroll manually:
const scrollToSection = (evt, id) => {
	const pack = document.getElementById(`pack-${id}`)
	if (pack) {
		pack.scrollIntoView({block: "start", behavior: "instant"})
	}
	evt?.preventDefault()
}

const NavBarItem = ({pack, iconOverride = null, onClickOverride = null, extraClass = null}) => html`
	<a href="#pack-${pack.id}" id="nav-${pack.id}" data-pack-id=${pack.id} title=${pack.title} class="${extraClass}"
	   onClick=${onClickOverride ? (evt => onClickOverride(evt, pack.id)) : (isMobileSafari ? (evt => scrollToSection(evt, pack.id)) : undefined)}>
		<div class="sticker">
			${iconOverride ? html`
				<span class="icon icon-${iconOverride}"/>
			` : html`
				<img src=${makeThumbnailURL(pack.stickers[0].url, pack.stickers[0].id)}
					alt=${pack.stickers[0].body} class="visible"
					onError=${evt => logRoomPackImageError(evt, pack, pack.stickers[0])} />
			`}
		</div>
	</a>
`

const Pack = ({pack, send}) => html`
	<section class="stickerpack" id="pack-${pack.id}" data-pack-id=${pack.id}>
		<h1>${pack.title}</h1>
		<div class="sticker-list">
			${pack.stickers.map(sticker => html`
				<${Sticker} key=${sticker.id} content=${sticker} send=${send} pack=${pack}/>
			`)}
		</div>
	</section>
`

const Sticker = ({content, send, pack}) => html`
	<div class="sticker" onClick=${send} data-sticker-id=${content.id}>
		<img data-src=${makeThumbnailURL(content.url, content.id)} alt=${content.body} title=${content.body}
					onError=${evt => logRoomPackImageError(evt, pack, content)}/>
	</div>
`

render(html`<${App}/>`, document.body)
