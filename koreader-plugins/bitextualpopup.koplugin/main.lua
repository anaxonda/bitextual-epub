--[[--
Bitextual translation popup prototype for KOReader.

This plugin adds Bitextual actions to KOReader's text selection and dictionary
lookup UI, then opens a scrollable popup with aligned translation context
loaded from a Bitextual sidecar JSON file next to the current book.
--]]--

local Dispatcher = require("dispatcher")
local Blitbuffer = require("ffi/blitbuffer")
local Device = require("device")
local InfoMessage = require("ui/widget/infomessage")
local JSON = require("json")
local ButtonTable = require("ui/widget/buttontable")
local CenterContainer = require("ui/widget/container/centercontainer")
local Font = require("ui/font")
local FrameContainer = require("ui/widget/container/framecontainer")
local Geom = require("ui/geometry")
local GestureRange = require("ui/gesturerange")
local HorizontalGroup = require("ui/widget/horizontalgroup")
local HorizontalSpan = require("ui/widget/horizontalspan")
local InputContainer = require("ui/widget/container/inputcontainer")
local LeftContainer = require("ui/widget/container/leftcontainer")
local MovableContainer = require("ui/widget/container/movablecontainer")
local RightContainer = require("ui/widget/container/rightcontainer")
local ScrollHtmlWidget = require("ui/widget/scrollhtmlwidget")
local Size = require("ui/size")
local TextViewer = require("ui/widget/textviewer")
local TextBoxWidget = require("ui/widget/textboxwidget")
local TitleBar = require("ui/widget/titlebar")
local UIManager = require("ui/uimanager")
local VerticalGroup = require("ui/widget/verticalgroup")
local VerticalSpan = require("ui/widget/verticalspan")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local ffiUtil = require("ffi/util")
local lfs = require("libs/libkoreader-lfs")
local util = require("util")
local _ = require("gettext")
local T = ffiUtil.template

local SETTINGS_KEY = "bitextual_popup"
local contextHead
local contextTail
local findSidecarPath
local normalizeText
local scoreParagraph
local htmlEscape
local stripMarkup
local truncateText
local emphasizeText
local emphasizeHtml
local chooseTargetHighlight
local buildPaneHtml
local buildDefinitionSnippet

local BitextualHtmlPopup = InputContainer:extend{
    title = nil,
    snippet_text = nil,
    left_html = nil,
    right_html = nil,
    css = nil,
}

function BitextualHtmlPopup:init()
    local screen_w = Device.screen:getWidth()
    local screen_h = Device.screen:getHeight()
    self.align = "center"
    self.region = Geom:new{ w = screen_w, h = screen_h }
    self.width = math.floor(screen_w - Device.screen:scaleBySize(30))
    self.height = math.floor(screen_h - Device.screen:scaleBySize(30))

    if Device:isTouchDevice() then
        local range = Geom:new{ w = screen_w, h = screen_h }
        self.ges_events = {
            TapClose = { GestureRange:new{ ges = "tap", range = range } },
            Swipe = { GestureRange:new{ ges = "swipe", range = range } },
            ForwardingTouch = { GestureRange:new{ ges = "touch", range = range } },
            ForwardingPan = { GestureRange:new{ ges = "pan", range = range } },
            ForwardingPanRelease = { GestureRange:new{ ges = "pan_release", range = range } },
        }
    end

    self.titlebar = TitleBar:new{
        width = self.width,
        align = "left",
        with_bottom_line = true,
        title = self.title,
        close_callback = function() self:onClose() end,
        show_parent = self,
    }

    self.button_table = ButtonTable:new{
        width = self.width - 2 * Size.padding.small,
        buttons = {{
            {
                text = _("Close"),
                callback = function() self:onClose() end,
            },
        }},
        zero_sep = true,
        show_parent = self,
    }

    local content_width = self.width - 2 * Size.padding.small
    local snippet_height = 0
    self.snippet_frame = nil
    if self.snippet_text and self.snippet_text ~= "" then
        local snippet_widget = TextBoxWidget:new{
            text = self.snippet_text,
            face = Font:getFace("xx_smallinfofont"),
            width = content_width - 2 * Size.padding.small,
            alignment = "left",
        }
        snippet_height = snippet_widget:getSize().h
        self.snippet_frame = FrameContainer:new{
            background = Blitbuffer.COLOR_LIGHT_GRAY,
            padding = Size.padding.small,
            margin = 0,
            bordersize = 1,
            snippet_widget,
        }
    end

    local panes_gap = Size.padding.small
    local pane_width = math.floor((content_width - panes_gap) / 2)
    local pane_height = self.height - self.titlebar:getHeight() - self.button_table:getSize().h - 2 * Size.padding.small
    if self.snippet_frame then
        pane_height = pane_height - snippet_height - Size.padding.small
    end
    if pane_height < Device.screen:scaleBySize(120) then
        pane_height = Device.screen:scaleBySize(120)
    end

    self.left_pane = ScrollHtmlWidget:new{
        html_body = self.left_html,
        is_xhtml = true,
        css = self.css,
        width = pane_width,
        height = pane_height,
        dialog = self,
        highlight_text_selection = true,
    }
    self.right_pane = ScrollHtmlWidget:new{
        html_body = self.right_html,
        is_xhtml = true,
        css = self.css,
        width = pane_width,
        height = pane_height,
        dialog = self,
        highlight_text_selection = true,
    }

    self.panes_group = HorizontalGroup:new{
        dimen = Geom:new{
            w = content_width,
            h = pane_height,
        },
        LeftContainer:new{
            dimen = Geom:new{
                w = pane_width,
                h = pane_height,
            },
            self.left_pane,
        },
        HorizontalSpan:new{ width = panes_gap },
        RightContainer:new{
            dimen = Geom:new{
                w = pane_width,
                h = pane_height,
            },
            self.right_pane,
        },
    }

    local content_children = {}
    if self.snippet_frame then
        table.insert(content_children, self.snippet_frame)
        table.insert(content_children, VerticalSpan:new{ width = Size.padding.small })
    end
    table.insert(content_children, self.panes_group)

    self.content = FrameContainer:new{
        padding = Size.padding.small,
        margin = Size.margin.small,
        bordersize = 0,
        VerticalGroup:new(content_children),
    }

    self.frame = FrameContainer:new{
        radius = Size.radius.window,
        padding = 0,
        margin = 0,
        background = Blitbuffer.COLOR_WHITE,
        VerticalGroup:new{
            self.titlebar,
            CenterContainer:new{
                dimen = Geom:new{
                    w = self.width,
                    h = self.content:getSize().h,
                },
                self.content,
            },
            CenterContainer:new{
                dimen = Geom:new{
                    w = self.width,
                    h = self.button_table:getSize().h,
                },
                self.button_table,
            },
        },
    }

    self.movable = MovableContainer:new{
        ignore_events = { "swipe", "touch", "pan", "pan_release" },
        self.frame,
    }

    self[1] = WidgetContainer:new{
        align = self.align,
        dimen = self.region,
        self.movable,
    }
end

function BitextualHtmlPopup:onShow()
    UIManager:setDirty(self, function()
        return "partial", self.frame.dimen
    end)
    return true
end

function BitextualHtmlPopup:onCloseWidget()
    UIManager:setDirty(nil, function()
        return "partial", self.frame.dimen
    end)
end

function BitextualHtmlPopup:onClose()
    UIManager:close(self)
    return true
end

function BitextualHtmlPopup:onTapClose(_, ges)
    if ges.pos:notIntersectWith(self.frame.dimen) then
        self:onClose()
        return true
    end
end

function BitextualHtmlPopup:onSwipe(arg, ges)
    if self.panes_group and ges.pos:intersectWith(self.panes_group.dimen) then
        local direction = ges.direction
        if direction == "west" or direction == "north" then
            self.left_pane:scrollText(1)
            self.right_pane:scrollText(1)
            return true
        elseif direction == "east" or direction == "south" then
            self.left_pane:scrollText(-1)
            self.right_pane:scrollText(-1)
            return true
        end
    end
    return self.movable:onMovableSwipe(arg, ges)
end

function BitextualHtmlPopup:onForwardingTouch(arg, ges)
    if not ges.pos:intersectWith(self.content.dimen) then
        return self.movable:onMovableTouch(arg, ges)
    end
    self.movable._touch_pre_pan_was_inside = false
end

function BitextualHtmlPopup:onForwardingPan(arg, ges)
    if self.movable._touch_pre_pan_was_inside then
        return self.movable:onMovablePan(arg, ges)
    end
end

function BitextualHtmlPopup:onForwardingPanRelease(arg, ges)
    if self.movable._touch_pre_pan_was_inside then
        return self.movable:onMovablePanRelease(arg, ges)
    end
end

local BitextualPopup = WidgetContainer:extend{
    name = "bitextualpopup",
    is_doc_only = true,
}

function BitextualPopup:init()
    self.settings = G_reader_settings:readSetting(SETTINGS_KEY, {
        enabled = true,
    })
    self:onDispatcherRegisterActions()
    self:registerHighlightButton()
    self.ui.menu:registerToMainMenu(self)
end

function BitextualPopup:onDispatcherRegisterActions()
    Dispatcher:registerAction("bitextual_show_context", {
        category = "none",
        event = "ShowBitextualContext",
        title = _("Bitextual translation context"),
        reader = true,
    })
end

function BitextualPopup:registerHighlightButton()
    if not (self.ui and self.ui.highlight and self.ui.highlight.addToHighlightDialog) then
        return
    end

    self.ui.highlight:addToHighlightDialog("06b_bitextual", function(this)
        return {
            text = _("Bitextual"),
            show_in_highlight_dialog_func = function()
                return self.settings.enabled and findSidecarPath(self.ui.document.file) ~= nil
            end,
            callback = function()
                UIManager:scheduleIn(0.1, function()
                    self:onShowBitextualContext()
                end)
                this:onClose(true)
            end,
        }
    end)
end

function BitextualPopup:addToMainMenu(menu_items)
    menu_items.bitextual_popup = {
        text = _("Bitextual popup"),
        sorting_hint = "search_settings",
        sub_item_table = {
            {
                text = _("Enable Bitextual actions"),
                checked_func = function()
                    return self.settings.enabled
                end,
                callback = function()
                    self.settings.enabled = not self.settings.enabled
                    G_reader_settings:saveSetting(SETTINGS_KEY, self.settings)
                end,
            },
            {
                text = _("Show current translation context"),
                callback = function()
                    self:onShowBitextualContext()
                end,
            },
        },
    }
end

function BitextualPopup:onWordLookedUp(word, title, is_manual)
    return false
end

function BitextualPopup:onDictButtonsReady(dict_popup, buttons)
    if not self.settings.enabled or not dict_popup or dict_popup.is_wiki_fullpage then
        return
    end
    if not (self.ui and self.ui.document and findSidecarPath(self.ui.document.file) ~= nil) then
        return
    end

    for _, row in ipairs(buttons) do
        for _, button in ipairs(row) do
            if button.id == "bitextual" then
                return
            end
        end
    end

    table.insert(buttons, 1, {{
        id = "bitextual",
        text = _("Bitextual"),
        callback = function()
            local lookup_word = dict_popup.lookupword
            local definition = dict_popup.definition
            dict_popup:onClose(true)
            UIManager:nextTick(function()
                self:onShowBitextualContext(lookup_word, definition)
            end)
        end,
    }})
end

function BitextualPopup:onShowBitextualContext(word, definition)
    if not self.settings.enabled then
        UIManager:show(InfoMessage:new{
            text = _("Bitextual popup is disabled in plugin settings."),
        })
        return true
    end

    local highlight = self.ui.highlight
    local selected_text = highlight and highlight.selected_text and highlight.selected_text.text
    if not selected_text or selected_text == "" then
        UIManager:show(InfoMessage:new{
            text = _("Select a word or text first."),
        })
        return true
    end

    local cleaned = util.cleanupSelectedText(selected_text)
    local lookup_word = util.cleanupSelectedText(word or cleaned)
    local book_title = self.ui.doc_props and self.ui.doc_props.display_title or _("Current book")
    local match, err = self:findBestMatch(lookup_word, cleaned)
    if not match then
        local message = err == "no-sidecar"
            and _("No Bitextual sidecar file found next to this book.")
            or _("No translation context match found for the current selection.")
        UIManager:show(InfoMessage:new{ text = message })
        return true
    end

    self:showMatchViewer({
        title = book_title,
        word = lookup_word,
        definition = buildDefinitionSnippet(definition),
        match = match,
    })
    return true
end

function BitextualPopup:findBestMatch(word, selected_text)
    local sidecar, err = self:loadSidecar()
    if not sidecar then
        return nil, err
    end

    local highlight = self.ui.highlight
    local raw_selected_text = selected_text or (highlight and highlight.selected_text and highlight.selected_text.text) or word
    local prev_context, next_context = nil, nil
    if highlight and highlight.getSelectedWordContext then
        prev_context, next_context = highlight:getSelectedWordContext(24)
    end

    local query = normalizeText(util.cleanupSelectedText(word or ""))
    local selected = normalizeText(util.cleanupSelectedText(raw_selected_text or ""))
    local prev_hint = contextTail(normalizeText(prev_context or ""))
    local next_hint = contextHead(normalizeText(next_context or ""))

    local best_match = nil
    local best_score = -1
    for _, section in ipairs(sidecar.sections or {}) do
        for _, paragraph in ipairs(section.paragraphs or {}) do
            local score = scoreParagraph(paragraph, query, selected, prev_hint, next_hint)
            if score > best_score then
                best_score = score
                best_match = {
                    section_title = section.title,
                    paragraph = paragraph,
                }
            end
        end
    end

    if best_match == nil or best_score <= 0 then
        return nil, "no-match"
    end
    return best_match
end

function BitextualPopup:loadSidecar()
    local book_path = self.ui and self.ui.document and self.ui.document.file
    if not book_path then
        return nil, "no-book"
    end

    local sidecar_path = findSidecarPath(book_path)
    if not sidecar_path then
        return nil, "no-sidecar"
    end

    local file = io.open(sidecar_path, "r")
    if not file then
        return nil, "no-sidecar"
    end

    local content = file:read("*all")
    file:close()
    local ok, decoded = pcall(JSON.decode, content)
    if not ok or type(decoded) ~= "table" then
        return nil, "invalid-sidecar"
    end
    return decoded
end

function BitextualPopup:showMatchViewer(context)
    local paragraph = context.match.paragraph
    local source = emphasizeText(paragraph.source or "", context.word)
    local target_word = chooseTargetHighlight(paragraph.target or "", context.word, context.definition)
    local target = emphasizeText(paragraph.target or "", target_word)

    local blocks = {
        T(_("Book: %1"), context.title or _("Current book")),
        T(_("Section: %1"), context.match.section_title or _("Unknown")),
    }
    if context.definition ~= "" then
        table.insert(blocks, "")
        table.insert(blocks, _("Dictionary"))
        table.insert(blocks, context.word .. ": " .. context.definition)
    end
    table.insert(blocks, "")
    table.insert(blocks, _("Source"))
    table.insert(blocks, source)
    table.insert(blocks, "")
    table.insert(blocks, _("Translation"))
    table.insert(blocks, target)

    local popup_ok = pcall(function()
        local popup = BitextualHtmlPopup:new{
            title = T(_("Translation context: %1"), context.word),
            snippet_text = context.definition ~= "" and T(_("Dictionary: %1: %2"), context.word, context.definition) or nil,
            left_html = buildPaneHtml(_("Source"), emphasizeHtml(paragraph.source or "", context.word)),
            right_html = buildPaneHtml(
                _("Translation"),
                emphasizeHtml(
                    paragraph.target or "",
                    chooseTargetHighlight(paragraph.target or "", context.word, context.definition)
                )
            ),
            css = [[
                body {
                    margin: 0;
                    padding: 0;
                }
                .bitextual-pane {
                    margin: 0;
                    padding: 0;
                }
                .bitextual-block {
                    margin: 0;
                    padding: 0;
                }
                .bitextual-block h3 {
                    margin: 0 0 0.1em 0;
                    font-size: 0.9em;
                    font-weight: bold;
                }
                .bitextual-block p {
                    margin: 0;
                    line-height: 1.25;
                }
                .bitextual-hit {
                    background-color: #fff2a8;
                    font-weight: bold;
                    padding: 0 0.08em;
                }
            ]],
        }
        UIManager:show(popup)
    end)

    if popup_ok then
        return
    end

    UIManager:show(TextViewer:new{
        title = T(_("Translation context: %1"), context.word),
        text_type = "lookup",
        text = table.concat(blocks, "\n"),
    })
end

scoreParagraph = function(paragraph, query, selected, prev_hint, next_hint)
    local source = normalizeText(paragraph.source or "")
    local score = 0

    if query ~= "" and source:find(query, 1, true) then
        score = score + 30
    end
    if selected ~= "" and source:find(selected, 1, true) then
        score = score + 60
    end
    if prev_hint ~= "" and source:find(prev_hint, 1, true) then
        score = score + 15
    end
    if next_hint ~= "" and source:find(next_hint, 1, true) then
        score = score + 15
    end
    return score
end

normalizeText = function(text)
    return text
        :gsub("[%c\r\n\t]+", " ")
        :gsub("%s+", " ")
        :gsub("^%s+", "")
        :gsub("%s+$", "")
        :lower()
end

contextTail = function(text)
    if #text <= 24 then
        return text
    end
    return text:sub(#text - 23)
end

contextHead = function(text)
    if #text <= 24 then
        return text
    end
    return text:sub(1, 24)
end

findSidecarPath = function(book_path)
    local stem = book_path:gsub("%.[^.]+$", "")
    local candidates = {
        stem .. ".bitextual.json",
        stem .. ".bt.json",
    }

    for _, candidate in ipairs(candidates) do
        if lfs.attributes(candidate, "mode") == "file" then
            return candidate
        end
    end
    return nil
end

htmlEscape = function(text)
    return (text or "")
        :gsub("&", "&amp;")
        :gsub("<", "&lt;")
        :gsub(">", "&gt;")
        :gsub('"', "&quot;")
        :gsub("'", "&#39;")
end

stripMarkup = function(text)
    return (text or "")
        :gsub("<br%s*/?>", "\n")
        :gsub("</p>", "\n")
        :gsub("<[^>]+>", " ")
        :gsub("&nbsp;", " ")
        :gsub("&amp;", "&")
        :gsub("&quot;", '"')
        :gsub("&#39;", "'")
        :gsub("&lt;", "<")
        :gsub("&gt;", ">")
        :gsub("[%c\r\t]+", " ")
        :gsub("%s+\n", "\n")
        :gsub("\n%s+", "\n")
        :gsub("%s+", " ")
        :gsub("^%s+", "")
        :gsub("%s+$", "")
end

truncateText = function(text, max_len)
    if #text <= max_len then
        return text
    end
    local clipped = text:sub(1, max_len)
    clipped = clipped:gsub("%s+%S*$", "")
    if clipped == "" then
        clipped = text:sub(1, max_len)
    end
    return clipped .. "…"
end

buildDefinitionSnippet = function(definition)
    if not definition or definition == "" then
        return ""
    end
    local plain = stripMarkup(definition)
    plain = plain:gsub("^[_%s]+", "")
    return truncateText(plain, 120)
end

escapeAndBreaks = function(text)
    return htmlEscape(text or ""):gsub("\n", "<br/>")
end

emphasizeText = function(text, needle)
    local raw_text = text or ""
    local raw_needle = util.cleanupSelectedText(needle or "")
    if raw_text == "" or raw_needle == "" then
        return raw_text
    end

    local start_idx, end_idx = raw_text:lower():find(raw_needle:lower(), 1, true)
    if not start_idx then
        return raw_text
    end

    return table.concat({
        raw_text:sub(1, start_idx - 1),
        "[[",
        raw_text:sub(start_idx, end_idx),
        "]]",
        raw_text:sub(end_idx + 1),
    })
end

emphasizeHtml = function(text, needle)
    local raw_text = text or ""
    local raw_needle = util.cleanupSelectedText(needle or "")
    if raw_text == "" or raw_needle == "" then
        return escapeAndBreaks(raw_text)
    end

    local start_idx, end_idx = raw_text:lower():find(raw_needle:lower(), 1, true)
    if not start_idx then
        return escapeAndBreaks(raw_text)
    end

    return escapeAndBreaks(raw_text:sub(1, start_idx - 1)) .. table.concat({
        "<span class=\"bitextual-hit\">",
        htmlEscape(raw_text:sub(start_idx, end_idx)),
        "</span>",
    }) .. escapeAndBreaks(raw_text:sub(end_idx + 1))
end

chooseTargetHighlight = function(target_text, source_word, definition_snippet)
    local candidates = {}
    local seen = {}

    local function addCandidate(candidate)
        candidate = util.cleanupSelectedText(candidate or "")
        candidate = candidate:lower()
        if #candidate < 3 or seen[candidate] then
            return
        end
        seen[candidate] = true
        table.insert(candidates, candidate)
    end

    addCandidate(source_word)
    for token in (definition_snippet or ""):gmatch("[%a\192-\255][%w\192-\255'%-]+") do
        addCandidate(token)
    end

    local target_lower = (target_text or ""):lower()
    for _, candidate in ipairs(candidates) do
        if target_lower:find(candidate, 1, true) then
            return candidate
        end
    end
    return nil
end

buildPaneHtml = function(label, content_html)
    return table.concat({
        "<div class=\"bitextual-pane\">",
        "<div class=\"bitextual-block\">",
        "<h3>", htmlEscape(label), "</h3>",
        "<p>", content_html, "</p>",
        "</div>",
        "</div>",
    })
end

return BitextualPopup
