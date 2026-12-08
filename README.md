[English](#-map) | [한국어](#-지도)

# 🗺️ Map

**Install Map**

[GitHub download](https://github.com/AmbasaS2/map)

```txt
https://github.com/AmbasaS2/map
```

## Who is this extension for? ✍️(◔◡◔)

- 🗺️ Anyone who wants to see nearby places and characters in the current RP scene on a map
- ✨ Anyone who wants to discover nearby events or quests
- 📓 Anyone who wants to apply only the information they like to the RP or collect it in a notebook

<b>Map generates information about nearby places and people based on the current location of your character and persona.</b><br />See what is happening in nearby places at the same time,<br />where people are and why they are there,<br />and which events you can take part in, all at once.

<b>You can apply the generated quests, events, and other information to your RP.<br />Only the items you explicitly apply enter the RP.</b>

## ⚡ Quick start

<b>Just once:</b> Extensions → Map<br />Choose a connection profile (Main API or a separate profile), theme, and output mode.

<b>Everyday use:</b> RP → Open or generate the map<br />Check places, people, and quests, then apply only what you like or collect it in the notebook.

Explore, search, and track when you need to! Information stored only in the notebook does not enter the RP.

![Explore the world around your RP](assets/readme/guide/en/mobile-map-intro.webp)

[View original screen](assets/readme/guide/en/full/preview.webp)

---

## 📖 User guide

![Extension settings](assets/readme/guide/en/map-guide-n02.webp)

### 1. Set up the extension first

Before opening the map, go to <b>Extensions → Map</b> and choose your connection profile, theme, and output mode!

Change the font size and use the debug log when needed.<br />The explanations below follow the order of the actual settings screen.

The map UI automatically follows the <b>SillyTavern display language</b>, with no separate language selector.

#### Connection profile

Choose <b>Main API</b> to use the currently active connection.<br />Choose a separate profile to send only map-related requests through that connection.

#### Map themes

**Marauder's Map (HP AU)**

A magical map with folded parchment, delicate ink decorations, ribbon-style place names, and footprints.

![Marauder's Map](assets/readme/guide/en/mobile-map-marauders.webp)

[View full screen](assets/readme/guide/en/full/preview.webp)

**S.H.I.E.L.D. (MCU AU)**

A dark command terminal with a grid, radar, and teal signals that show where places and people are.

![S.H.I.E.L.D. Field Locator](assets/readme/guide/en/mobile-map-shield.webp)

[View full screen](assets/readme/guide/en/full/shield.webp)

**Around**

A navigation-style map with a bright background, clean place markers, and a blue current-location marker.<br />Existing Bonbon Board settings migrate to Around.<br />Your map, notebook, and tracking records carry over.

![Around](assets/readme/guide/en/mobile-map-around.webp)

[View full screen](assets/readme/guide/en/full/around.webp)

Each theme uses its own default map board.<br />The model generates the emojis used to mark places.

Whichever theme you choose, the map content follows the world and era of your current RP.

![Map extension settings](assets/readme/guide/en/mobile-map-settings.webp)

[View original screen](assets/readme/guide/en/full/settings.webp)

#### Output mode

**Basic**

Generates 6\~9 locations and 3\~5 quests with detailed descriptions.<br />The maximum output for a full map is 8,000 tokens.<br />+ Revelio, Nearby Scan, Explore nearby: up to 5,000 tokens<br />Find person: up to 2,500 tokens<br /><br />These are maximum output limits per request, not actual usage. Usage depends on the scene and model.

**Saver**

Reduces the map to 4\~7 locations and 2\~3 quests, with shorter location descriptions.<br />The maximum output for a full map is 4,000 tokens.<br />+ Revelio, Nearby Scan, Explore nearby: up to 2,500 tokens<br />Find person: up to 1,500 tokens<br /><br />These are maximum output limits per request.<br />Actual usage depends on the scene and model.

Saver mode uses the same criteria for people and footprints at each location.<br />If the output is too long or the cost is a concern, start with Saver!

**Why does Map generate so much output?**

Rather than creating each place and person separately, this extension builds them together.<br />That keeps the information about where people are, why they are there, and what is happening at each place at the same time logically consistent.

The displayed token counts are <b>maximum output limits per request</b>, not actual usage.<br />Actual output depends on RP length, the number of people, scene complexity, and the model.

#### Map font size

Adjust the text on the map from 10\~24 px.<br />The default is 13 px, and the same scale is used for all three themes.<br />Ordinary text inherits the current SillyTavern font.<br />The Marauder's Map title, spell, and close button retain their own serif font.

#### Debug log

Open **Debug logs** at the bottom of extension settings if something goes wrong.
Use the filter or refresh the list, then copy the full log.
Only recent diagnostic events are held in memory. Chat text, prompts and API keys are not included.

When map generation or saving does not work properly, you can view and copy recent request logs.<br />Up to 40 entries are kept on the current page and disappear when you reload it.<br />If you encounter an error, please share the log with me.<br />Before sharing, check that it contains no private conversation content or personal information.

---

### 2. Open the map

Select <b>Map</b> in the Extensions menu.<br />When the opening screen appears, press the button for your chosen theme.

**Marauder's Map**

Cast the spell to unfold the map.

**S.H.I.E.L.D. Field Locator**

For a new map, press <b>Authenticate and connect</b>. For a saved map, press <b>Authenticate and restore records</b>.

**Around**

Press <b>Open map</b>.

- If the current chat already has a saved map, it opens as it is.
- A new map is generated from recent RP only when no saved map exists.
- Closing the map window does not stop generation already in progress.
- If you switch chats or disable the extension during generation, the request is cancelled so that a late result cannot be saved to another chat.

---

### 3. Look around the map board

The current area, time of day, and scene summary appear at the top of the map.<br />S.H.I.E.L.D. also displays the last-checked time.<br />In a wide desktop window, details open beside the map board. In narrow or short windows, and on tablets or phones, details open below it.

![Map board layout](assets/readme/guide/en/mobile-map-wide.webp)

[View original screen](assets/readme/guide/en/full/wide.webp)

**Locations**

Tap a location to see its current situation, nearby people, and quests.<br />The number beside a location is the number of quests you can find there.

**Current location and selected location**

The current location is where the two protagonists actually are.<br />The selected location is the place you are looking at. Viewing another place does not change your actual current location.<br />Press <b>Current location</b> below the map board to view that location again.<br />Your actual location in the RP does not change.

**Footprints, location signals, and character markers**

Open the location and status of a person shown on the map.

**Floating emojis**

Open animals, objects, letters, doors, packages, and other things found by exploring.

**Handle below the map board**

Drag it up or down to change the board's height.

Use the <b>Person</b> and <b>Discovery</b> buttons below the map board to show or hide each type of marker.<br />Only the display changes; no AI request is sent and no data is saved.<br />Notebook and RP application information remain intact.<br />People and discovery markers are displayed individually according to their locations on the map.<br />If the screen is very narrow or the markers are too crowded to display them all, open the <b>Marker list</b> below the map board to see the remaining ones.

#### Top buttons

The control buttons sit on the right, directly above the map board and below the scene summary.<br />Here is what they do, in display order.

**Continue and refresh (circular arrows)**

Reads the recent RP together with the existing map and updates the world continuously.<br />Keeps the identities of matching locations, people, and quests, without automatically making suggested map events canon.

**Generate a fresh map (document with a plus sign)**

After confirmation, generates a new map separately from the existing one.<br />The notebook and already applied information are kept, and the previous map can be restored once.

**Restore previous map (back arrow)**

Restores the state immediately before the last refresh of the entire map or a single location.

**Search (magnifying glass)**

Find a person's location or search for places that suit the current RP.

**Notebook (book)**

Manage applied or collected information and people you are tracking.

**Map memory (brain)**

View a summary of the locations, quests, and application states stored in the current map.

---

### 4. Check locations, people, and quests on the mini-map

![Location details and quests](assets/readme/guide/en/mobile-map-location.webp)

[View original screen](assets/readme/guide/en/full/board.webp)

#### Locations

Tap a location to see its <b>current situation, nearby people, and quests</b>.<br />The `🔄` on the location card refreshes only that location.<br />It is different from refreshing the whole map with the top button.

#### People

Tap a footprint, location signal, or character marker to see a person's current location and activity, relationships, belongings, and potential leads.<br />If only a name and location have been saved, opening the person for the first time generates and saves their details.<br />You can regenerate the details if they no longer match the current map signal.

#### Quests

Rather than restating what the two protagonists are doing, quests focus on events already happening in other locations at the same time.<br />They show the current situation, possible ways to get involved, and expected rewards such as objects, equipment, access, promises, help, or information.<br />Press <b>Quests</b> below the map board to see quests from all locations and their application states together.<br />Tap a location name in the list to view that place.<br />Choose how to apply each quest individually from the location details or the full quest list.

<b>Simply reading information does not add it to the RP.</b><br />Choose an application mode for the items you want.

---

### 5. Decide whether to apply information or just collect it

![Apply locations and quests](assets/readme/guide/en/mobile-map-apply.webp)

[View original screen](assets/readme/guide/en/full/location-apply.webp)

![All quests](assets/readme/guide/en/mobile-map-quests.webp)

[View original screen](assets/readme/guide/en/full/quest-overview.webp)

![Collect in the notebook](assets/readme/guide/en/mobile-map-notebook.webp)

[View full screen](assets/readme/guide/en/full/notebook-confirm.webp)

**🪄 Apply as background**

Pass the selected information to subsequent RP as background context.

**👤 Apply to the character**

Pass the information so that the character can notice it first.

**🧍 Apply to the user**

Pass the information so that the user can notice it first.

**📓 Collect in the notebook only**

Keep the information without adding it to the RP.<br />When collecting a location with linked quests, choose whether to collect just the location or both the location and its quests.

**🗑️ Clear application**

Remove the application setting. The original map item remains.

<b>Only information you explicitly apply enters the next RP response.</b><br />Information stored only in the notebook is not injected.<br />Applied content is not pasted into the input box; it is passed as background information through the extension prompt when the next response is generated.

---

### 6. Explore when you want to find more

![Start a discovery request](assets/readme/guide/en/mobile-map-discover.webp)

[View full screen](assets/readme/guide/en/full/discover-trigger.webp)

![Discovery details](assets/readme/guide/en/mobile-map-discovery.webp)

[View original screen](assets/readme/guide/en/full/discovery-detail.webp)

Press the button at the top right of the map board to send a separate request for specific objects and changes that are not yet visible on the current map.

Depending on the theme, it is called 🪄 Revelio, 📡 Nearby Scan, or 🔎 Explore nearby.

Basic mode aims for 5\~7 discoveries, and Saver mode aims for 3\~5.<br />Duplicates or formatting errors may reduce the actual number.<br />Each entry shows what you found, its current state, what may change if you leave it alone, and possible actions to try.

New discoveries show an evidence level: <b>Confirmed in RP / Inferred / Rumor</b>.<br />Only information connected to something directly confirmed in the RP is classified as confirmed; previous AI-generated map descriptions alone do not establish facts.<br />These classifications are also AI judgments, not guarantees of truth.<br />Even if you apply an inference or rumor, it is passed to the RP without treating it as established fact.

Discoveries appear on the map as emojis suited to the objects themselves.<br />Exploring again replaces uncollected markers with new results. Items already collected or applied remain in the notebook.<br />Choosing Hide from current map in a discovery's details removes only its map marker, leaving notebook and RP application information intact.

---

### 7. Search for a person or place

The following English guide images recreate Chapchu's RP example from the Korean captures.

![Search people and places](assets/readme/guide/en/map-guide-n13.webp)

*Chapchu, chop-chop.*

Press the `🔎` at the top to open <b>Find person</b> and <b>Find place</b>.

**Find person**

First, check people who are already on the map.<br />If details exist, they are shown as they are. If only a name or location is known, the map keeps that location and checks the person's current activity and belongings in more detail.<br /><br />For people not on the map, the search uses the current RP's world, time, role, and movement.<br />Press <b>Show on map</b> to place a location signal at the search result's location. If that location does not exist on the map, the search location is also added.

**Find place**

Quickly choose <b>Restaurants, Date spots, Trending places, or Walking routes</b>, or enter your own conditions.<br /><br />Results may include a description, what the place is known for, its signature feature, and possible scenes.

Person search history is automatically saved in the notebook.<br /><b>Track future movements</b> lets you check for a new location after the RP progresses.<br />People and places you search for do not automatically enter the RP.

![Enter a search query](assets/readme/guide/en/map-guide-n14.webp)

*Let's look for Voldemort at peaceful DKU.*

![Read a character profile](assets/readme/guide/en/map-guide-n15.webp)

*Edgelord.*

![Show on map or track](assets/readme/guide/en/map-guide-n16.webp)

*Sure, okay.*

![Character position on map](assets/readme/guide/en/map-guide-n17.webp)

*Press Show on map, and the person you searched for actually turns up on the map...*

---

### 8. Manage the notebook and tracking list

An RP example of viewing a previously searched person in the notebook.

![Notebook and tracking history](assets/readme/guide/en/map-guide-n18.webp)

*Voldemort from DKU, recorded in the notebook.*

#### What you can see in the notebook

- Applied or collected locations, quests, discoveries, and person information
- Tracked people and their previous movements
- Person search history
- Collected place search results

Collected items can be changed to an application mode or deleted later.<br />Saving the same source again updates it with the latest content, and unique collected items are not automatically deleted because of their count.

#### Track a person

Press <b>Track</b> in a person's details to check their later locations and movements in the notebook.<br /><b>Where are they now?</b> reads recent RP and updates their location and activity. <b>Previous movements</b> opens the records you checked earlier.

Press <b>Show tracked locations on map</b> to connect locations on the current map with tracking records.<br />Solid lines represent high-confidence recorded points; dashed lines include inferred connections.<br />This does not mean an actual road has been confirmed, and locations missing from the map are not connected.

<b>The current and previous maps are saved per chat.</b><br />Notebook and tracking information is saved in a character-shared JSON file for each server user (`files/map-notebook-<hash>.json`), so it carries over to other chats with the same character and across PCs and phones.

The old shared notebook in settings.json is only cleaned up after the new file and recovery backup have been verified.<br />Saving stops if a file is missing, an older version conflicts, or a save error occurs.<br />If you save almost simultaneously on two devices, the last change may appear in the current notebook, while each change remains in its recovery copy.<br />If you changed the notebook on another device, reload the page before using it.

---

### 9. Refresh or restore when needed

**Continue and refresh (top button)**

Reads recent RP and the existing map to update the world continuously.

**Generate a fresh map**

After confirmation, generates a new map separately from the existing one.<br />The notebook and RP application information remain intact.

**🔄 on a location card**

Refreshes only the selected location.

**↩️**

Restores the state immediately before the last refresh of the whole map or a single location.

Only one previous map is kept in the current chat.<br />Using Restore consumes that recovery record.

<b>Clean up shared map data</b> is also available in Extension Management.<br />Select a character to delete that character's <b>notebook and applied information, footprint details, tracked people and previous movements, place recommendations, and person search history</b>.<br />The current map, previous map, and discovery markers saved in each chat stay intact, as do the map theme and API connection settings.<br />The current character's applied RP information is also removed from the context used for the next response immediately after cleanup.

---

### When AI is called

- <b>Uses AI:</b> Generate a new map, continue and refresh the map, refresh a location, find a person not on the map, find a place, explore, and refresh a tracked person
- <b>Uses AI when details are missing or no longer match the current location signal:</b> Footprint details
- <b>Does not use AI:</b> Reopen saved maps, locations, or person information, and change application or collection modes

### The end

- The map is generated from the current RP and character information, but nearby information not directly mentioned in the RP may be inferred or newly suggested by AI.
- Generated locations and quests are not established canon.<br />Choose and apply only what you like.
- If no response is generated, first check whether your selected connection profile still exists and whether the connection is working.
- If a new map is generated while person information is being read, a late result based on the previous map is not saved to the current map.
- If you encounter a problem, you can copy the debug log from the extension settings.<br />Before sharing it with me, check that it does not contain conversation content or personal information.

---

# 🗺️ 지도

**지도 설치하기**

[GitHub 다운로드](https://github.com/AmbasaS2/map)

```txt
https://github.com/AmbasaS2/map
```

## 이 확장, 누가 쓰면 좋을까? ✍️(◔◡◔)

- 🗺️ 현재 RP 장면의 주변 장소와 인물 위치를 지도처럼 확인하고 싶은 사람
- ✨ 주변에서 벌어지는 사건이나 퀘스트를 발견하고 싶은 사람
- 📓 마음에 드는 정보만 RP에 반영하거나 수첩에 모아 두고 싶은 사람

<b>캐릭터와 페르소나가 있는 현재 위치를 바탕으로 주변 장소와 인물 정보를 생성합니다.</b><br />같은 시각 주변 장소에서 무슨 일이 벌어지는지,<br />인물은 어디에 있고 왜 그곳에 있는지,<br />어떤 사건에 참여할 수 있는지를 한 번에 펼쳐 봅니다.

<b>생성된 퀘스트와 사건 등의 정보를 RP에 반영할 수 있습니다.<br />직접 반영한 항목만 RP에 들어갑니다.</b>

## ⚡ 간단 사용 설명

<b>처음 한 번:</b> 확장 관리 → 지도<br />연결 프로필(메인 API 또는 별도 프로필), 테마, 출력 모드 선택

<b>평소에는:</b> 롤플 → 지도 열기 또는 생성<br />장소, 인물, 퀘스트를 확인하고 마음에 드는 정보만 반영하거나 수첩에 수집합니다.

탐색, 검색, 추적은 필요할 때! 수첩에만 저장한 정보는 RP에 들어가지 않습니다.

![지도 사용 안내](assets/readme/guide/ko/mobile-map-intro.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/preview.jpg)

---

## 📖 사용 설명서

![지도 사용 안내](assets/readme/guide/ko/map-guide-n02.webp)

### 1. 확장 관리에서 먼저 설정

지도를 열기 전에 <b>확장 관리 → 지도</b>에서 연결 프로필, 테마, 출력 모드부터 선택!

글씨 크기와 디버그 로그는 필요할 때 바꾸세요.<br />아래 설명은 실제 설정 화면 순서와 같습니다.

지도 UI는 별도의 언어 선택 없이 <b>SillyTavern의 화면 언어</b>를 따릅니다.

#### 연결 프로필

<b>메인 API</b>를 고르면 현재 연결을 사용합니다.<br />별도 프로필을 고르면 지도 관련 요청만 그 연결로 처리합니다.

#### 지도 테마

**Marauder’s Map (HP AU)**

접힌 양피지, 섬세한 잉크 장식과 리본형 장소명, 발자국이 어우러지는 마법 지도입니다.

![지도 사용 안내](assets/readme/guide/ko/mobile-map-marauders.webp)

[전체 화면 보기](assets/readme/guides/v3.2.26/preview.jpg)

**S.H.I.E.L.D. (MCU AU)**

어두운 관제 단말의 격자와 레이더, 청록색 신호로 장소와 인물의 위치를 확인합니다.

![지도 사용 안내](assets/readme/guide/ko/mobile-map-shield.webp)

[전체 화면 보기](assets/readme/guides/v3.2.26/shield.jpg)

**Around**

밝은 배경과 깔끔한 장소 표식, 파란색 현재 위치가 있는 내비게이션 스타일입니다.<br />기존 Bonbon Board 설정은 Around로 이전됩니다.<br />지도, 수첩, 추적 기록은 그대로 이어집니다.<br />

![지도 사용 안내](assets/readme/guide/ko/mobile-map-around.webp)

[전체 화면 보기](assets/readme/guides/v3.2.26/around.jpg)

각 테마는 고유한 기본 지도판을 사용합니다.<br />지도에 놓이는 장소 이모지는 모델이 생성합니다.

어느 테마를 골라도 지도 내용은 현재 RP의 세계와 시대를 따릅니다.

![지도 사용 안내](assets/readme/guide/ko/mobile-map-settings.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/settings.jpg)

#### 출력 모드

**기본**

장소 6\~9개와 퀘스트 3\~5개를 충분한 설명과 함께 만듭니다.<br />전체 지도 최대 출력 한도는 8,000토큰입니다.<br />+ Revelio, 주변 상황 탐색, 주변 탐색: 최대 5,000토큰<br />인물 찾기: 최대 2,500토큰<br /><br />이는 요청별 최대 출력 한도이며, 실제 사용량은 장면과 모델에 따라 달라집니다.

**절약**

장소 4\~7개와 퀘스트 2\~3개로 줄이고 장소 설명을 압축합니다.<br />전체 지도 최대 출력 한도는 4,000토큰입니다.<br />+ Revelio, 주변 상황 탐색, 주변 탐색: 최대 2,500토큰<br />인물 찾기: 최대 1,500토큰<br /><br />이는 요청별 최대 출력 한도이며, <br />실제 사용량은 장면과 모델에 따라 달라집니다.

절약 모드도 장소별 인물과 발자국은 같은 기준으로 생성합니다.<br />출력이 길거나 비용이 부담스럽다면 절약으로 시작하세요!

**지도 출력량이 큰 이유?**

이 확장은 여러 장소와 인물을 따로 만들지 않고 한 번에 구성합니다.<br />그래야 각 인물이 어디에 있고 왜 그곳에 있는지, 같은 시각 각 장소에서 무슨 일이 벌어지는지 논리적으로 구성됩니다. 

표시된 토큰 수는 실제 사용량이 아니라 <b>요청별 최대 출력 한도</b>입니다.<br />실제 출력량은 RP 길이, 등장인물 수, 장면의 복잡도와 사용하는 모델에 따라 달라집니다.

#### 지도 글씨 크기

지도 안의 글씨를 10\~24px 범위에서 조절합니다.<br />기본값은 13px이며 세 테마에 같은 배율이 적용됩니다.<br />일반 글씨는 현재 실리태번의 글꼴을 상속합니다.<br />마루더즈 맵의 제목, 주문, 닫기 버튼은 고유 세리프체를 유지합니다.

#### 디버그 로그

확장 설정 맨 아래에 있는 **디버그 로그**를 열어주세요.
일반, 경고, 오류를 구분해서 볼 수 있고 로그 복사로 전체 기록을 보낼 수 있어요.
최근 기록만 메모리에 남기며 대화 원문, 프롬프트, API 키는 포함하지 않아요.

지도 생성이나 저장이 제대로 되지 않을 때 최근 요청 기록을 확인하고 복사합니다.<br />로그는 현재 페이지에만 최대 40건 남고 새로고침하면 사라집니다.<br />오류가 생기면 이 로그를 제게 공유해 주세요.<br />공유하기 전에 대화 내용이나 개인정보가 들어 있지 않은지 확인해 주세요.

---

### 2. 지도를 엽니다

확장 메뉴에서 <b>지도</b>를 누릅니다.<br />시작 화면이 열리면 선택한 테마의 버튼을 누릅니다.

**Marauder’s Map**

주문을 눌러 지도를 펼칩니다.

**S.H.I.E.L.D. Field Locator**

새 지도는 <b>보안 인증 후 신호망 접속</b>, 저장된 지도는 <b>보안 인증 후 기록 복원</b>을 누릅니다.

**Around**

<b>지도 열기</b>를 누릅니다.

- 현재 채팅에 저장된 지도가 있으면 그대로 다시 엽니다.
- 저장된 지도가 없을 때만 최근 RP를 읽어 새 지도를 만듭니다.
- 지도 창을 닫아도 진행 중인 생성은 계속됩니다.
- 생성 중 다른 채팅으로 이동하거나 확장을 끄면, 늦게 도착한 결과가 다른 채팅에 저장되지 않도록 취소됩니다.

---

### 3. 지도판 확인

지도 위쪽에는 현재 구역, 시간대와 장면 요약이 표시됩니다.<br />S.H.I.E.L.D.에서는 마지막 확인 시각도 함께 표시됩니다.<br />넓은 데스크톱 창에서는 지도판 옆에, 좁거나 낮은 창과 태블릿과 모바일에서는 지도판 아래에 상세 정보가 열립니다.

![지도 사용 안내](assets/readme/guide/ko/mobile-map-wide.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/wide.jpg)

**장소**

누르면 현재 상황, 주변 인물과 퀘스트가 열립니다.<br />장소 옆 숫자는 그곳에서 확인할 수 있는 퀘스트 수입니다.

**현재 위치와 선택한 장소**

현재 위치는 주인공 두 사람이 실제로 있는 장소입니다.<br />선택한 장소는 사용자가 지금 열어 본 곳이며, 다른 장소를 확인해도 실제 현재 위치는 바뀌지 않습니다.<br />지도판 아래 <b>현재 위치</b>를 누르면 해당 장소를 다시 확인할 수 있습니다.<br />RP 속 실제 위치는 바뀌지 않습니다.

**발자국, 위치 신호, 인물 표식**

지도에 잡힌 인물의 위치와 상태를 엽니다.

**떠 있는 이모지**

탐색으로 발견한 동물, 물건, 편지, 문과 소포 등을 엽니다.

**지도판 아래 손잡이**

위아래로 끌어 지도판 높이를 조절합니다.

지도판 아래 <b>인물</b>과 <b>발견</b> 버튼으로 각 표식을 켜거나 끌 수 있습니다.<br />표시만 바뀌며 AI 호출이나 데이터 저장은 발생하지 않습니다.<br />수첩과 RP 반영 정보도 그대로 남습니다.<br />인물과 발견 표식은 원래 지도 위치 흐름에 맞춰 개별적으로 표시합니다.<br />화면이 매우 좁거나 표식이 밀집해 모두 놓기 어려운 경우 지도판 아래 <b>표식 목록</b>에서 나머지도 열어 볼 수 있습니다.

#### 상단 버튼

조작 버튼은 장면 설명 아래, 지도판 바로 위 오른쪽에 있습니다.<br />아래는 표시 순서에 따른 기능입니다.

**이어서 갱신 (순환 화살표)**

최근 RP와 기존 지도를 함께 읽어 세계를 이어 갱신합니다.<br />이름이 일치하는 장소, 인물, 퀘스트의 식별 정보를 유지하며, 지도에서 제안한 사건을 자동으로 확정하지 않습니다.

**새 지도 생성 (＋가 붙은 문서)**

확인 후 기존 지도와 별도로 새 지도를 생성합니다.<br />수첩과 이미 반영한 정보는 유지되며 직전 지도는 한 번 복원할 수 있습니다.

**직전 지도 복구 (되돌리기 화살표)**

전체 지도 또는 장소 하나를 새로고침하기 직전 상태로 되돌립니다.

**검색 (돋보기)**

인물의 위치를 찾거나 현재 RP에 어울리는 장소를 검색합니다.

**수첩 (책)**

반영하거나 수집한 정보와 추적 중인 인물을 관리합니다.

**지도 메모리 (뇌)**

현재 지도에 저장된 장소, 퀘스트와 반영 상태를 요약해서 봅니다.

---

### 4. 미니맵의 장소, 인물, 퀘스트 확인

![지도 사용 안내](assets/readme/guide/ko/mobile-map-location.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/board.jpg)

#### 장소

장소를 누르면 그곳의 <b>현재 상황, 주변 인물, 퀘스트</b>가 열립니다.<br />장소 카드 안의 <code>🔄</code>는 선택한 장소 하나만 다시 확인합니다.<br />상단의 전체 지도 새로고침과는 다릅니다.

#### 인물

발자국, 위치 신호, 인물 표식을 누르면 현재 위치와 행동, 관계, 소지품과 이어갈 만한 단서를 확인할 수 있습니다.<br />이름과 위치만 저장된 인물은 처음 열 때 상세 정보를 생성해 저장합니다.<br />현재 지도 신호와 상세 정보가 더 이상 일치하지 않으면 다시 생성할 수 있습니다.

#### 퀘스트

주인공 두 사람이 지금 하는 일을 다시 적기보다, 같은 시각 다른 장소에서 이미 진행 중인 사건을 중심으로 제안합니다.<br />현재 상황, 참여할 수 있는 지점과 물건, 장비, 출입 권한, 약속, 도움, 정보 등의 예상 보상이 함께 표시됩니다.<br />지도판 아래 <b>퀘스트</b>를 누르면 모든 장소의 퀘스트와 반영 상태를 한꺼번에 확인할 수 있습니다.<br />목록에서 장소 이름을 누르면 그곳으로 이동합니다.<br />장소 상세와 전체 퀘스트 목록에서 원하는 퀘스트의 반영 방식을 개별적으로 선택할 수 있습니다.

<b>읽기만 했을 때 RP에 들어가지는 않습니다.</b><br />필요한 항목의 반영 방식을 직접 선택해야 합니다.

---

### 5. 반영할지, 수첩에만 넣을지 정하기

![지도 사용 안내](assets/readme/guide/ko/mobile-map-apply.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/location-apply.jpg)

![지도 사용 안내](assets/readme/guide/ko/mobile-map-quests.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/quest-overview.jpg)

![지도 사용 안내](assets/readme/guide/ko/mobile-map-notebook.webp)

[전체 화면 보기](assets/readme/guides/v3.2.26/notebook-confirm.jpg)

**🪄 배경 반영**

선택한 정보를 이후 RP의 배경으로 전달합니다.

**👤 캐릭터에게 반영**

캐릭터가 해당 정보를 먼저 알아차리도록 전달합니다.

**🧍 유저에게 반영**

유저가 해당 정보를 먼저 알아차릴 수 있도록 전달합니다.

**📓 수첩에만 수집**

RP에는 넣지 않고 보관만 합니다.<br />연결 퀘스트가 있는 장소를 수집할 때는 장소만 수집할지, 장소와 퀘스트를 함께 수집할지 선택할 수 있습니다.

**🗑️ 반영 해제**

반영 설정을 풉니다.<br />지도 원본 항목은 남습니다.

<b>직접 반영한 정보만 다음 RP에 들어갑니다.</b><br />수첩에만 저장한 정보는 주입되지 않습니다.<br />반영 내용은 입력창에 붙지 않고, 다음 답변을 만들 때 확장 프롬프트의 배경 정보로 전달됩니다.

---

### 6. 더 찾고 싶을 때 탐색

![지도 사용 안내](assets/readme/guide/ko/mobile-map-discover.webp)

[전체 화면 보기](assets/readme/guides/v3.2.26/discover-trigger.jpg)

![지도 사용 안내](assets/readme/guide/ko/mobile-map-discovery.webp)

[원본 화면 보기](assets/readme/guides/v3.2.26/discovery-detail.jpg)

지도판 오른쪽 위의 버튼을 누르면 현재 지도에 아직 표시되지 않은 구체적인 대상과 변화를 별도 요청으로 찾습니다. 

테마에 따라 🪄 Revelio, 📡 주변 상황 탐색, 🔎 주변 탐색으로 표시됩니다.

기본 모드는 5\~7개, 절약 모드는 3\~5개의 발견을 목표로 만듭니다.<br />중복이나 형식 오류가 있으면 실제 개수는 더 적을 수 있습니다.<br />각 항목에는 무엇을 발견했는지, 지금 어떤 상태인지, 그대로 두면 무엇이 달라지는지와 해볼 수 있는 행동이 표시됩니다.

새로운 발견물은 <b>RP에서 확인 / 추정 / 소문</b>으로 근거 수준을 표시합니다.<br />직접 RP에서 확인한 내용과 연결되는 경우에만 확인으로 분류하고, 이전 AI 지도 설명만으로 사실을 확정하지 않습니다.<br />이 구분 역시 AI 판단이므로 사실을 보증하는 것은 아닙니다.<br />추정이나 소문을 반영하더라도 확정 사실로 취급하지 않도록 전달합니다.

발견물은 실제 대상에 맞는 이모지로 지도 위에 놓입니다.<br />다시 탐색하면 아직 수집하지 않은 표식은 새 결과로 바뀌고, 이미 수집하거나 반영한 항목은 수첩에 남습니다.<br />발견 상세에서 현재 지도에서 숨기기를 선택하면 지도 표식만 치우며 수첩과 RP 반영 정보는 유지됩니다.

---

### 7. 필요한 인물이나 장소 검색

아래는 챱츄의 실제 RP 사용 예시입니다.

![챱츄 후드리챱챱](assets/readme/guide/ko/map-guide-n13.webp)

*챱츄 후드리챱챱*

상단의 <code>🔎</code>를 누르면 <b>인물 찾기</b>와 <b>장소 찾기</b>가 열립니다.

**인물 찾기**

현재 지도에 있는 인물부터 확인합니다.<br />상세 정보가 있으면 그대로 보여 주고, 이름이나 위치만 있으면 그 위치를 유지한 채 현재 행동과 소지품을 한 번 자세히 확인합니다.<br /><br />지도에 없는 인물은 현재 RP의 세계, 시점, 역할과 동선을 바탕으로 찾습니다.<br /><b>지도에 표시</b>를 누르면 검색된 장소에 위치 신호를 놓고, 그 장소가 지도에 없다면 검색 결과용 장소도 함께 추가합니다.

**장소 찾기**

<b>맛집, 데이트 명소, 요즘 핫플레이스, 산책 코스</b>를 빠르게 고르거나 원하는 조건을 직접 적습니다.<br /><br />검색 결과에는 장소 소개, 유명한 이유, 시그니처와 가능한 장면이 표시될 수 있습니다.

인물 검색 기록은 수첩에 자동으로 저장됩니다.<br /><b>계속 추적</b>은 RP가 진행된 뒤 새 위치를 다시 확인할 때 사용합니다.<br />검색한 인물이나 장소도 자동으로 RP에 들어가지는 않습니다.

![평화로운 DKU에서 볼드모트를 찾아보겠습니다](assets/readme/guide/ko/map-guide-n14.webp)

*평화로운 DKU에서 볼드모트를 찾아보겠습니다*

![중2병](assets/readme/guide/ko/map-guide-n15.webp)

*중2병*

![그래라](assets/readme/guide/ko/map-guide-n16.webp)

*그래라*

![검색된 인물을 ‘지도에 표시’를 누르면 기어이 지도 위로 나타나 버립니다…](assets/readme/guide/ko/map-guide-n17.webp)

*검색된 인물을 ‘지도에 표시’를 누르면 기어이 지도 위로 나타나 버립니다…*

---

### 8. 수첩과 추적 목록 관리

앞서 검색한 인물을 수첩에서 확인하는 RP 사용 예시입니다.

![수첩에 기록된 DKU의 볼드모트](assets/readme/guide/ko/map-guide-n18.webp)

*수첩에 기록된 DKU의 볼드모트*

#### 수첩에서 보는 것

- 반영하거나 수집한 장소, 퀘스트, 발견물과 인물 정보
- 추적 중인 인물과 이전 동선
- 인물 검색 기록
- 수집한 장소 검색 결과

수집한 항목은 나중에 반영 방식으로 바꾸거나 삭제할 수 있습니다.<br />같은 원본을 다시 저장하면 최신 내용으로 갱신되며, 고유한 수집 항목이 개수 때문에 자동으로 삭제되지는 않습니다.

#### 인물 추적

인물 정보에서 <b>추적</b>을 누르면 수첩에서 이후 위치와 동선을 다시 확인할 수 있습니다.<br /><b>지금 어디 있지?</b>는 최근 RP를 읽어 위치와 행동을 갱신하고, <b>이전 동선</b>에서는 앞서 확인한 기록을 펼쳐봅니다.

<b>동선 지도 보기</b>를 누르면 현재 지도에 있는 장소와 추적 기록을 대응해 연결합니다.<br />실선은 신뢰도가 높은 기록 지점, 점선은 추정이 포함된 연결을 나타냅니다.<br />실제 도로가 확인됐다는 뜻은 아니며 지도에 없는 장소는 이어 그리지 않습니다.

<b>현재 지도와 직전 지도는 채팅별로 저장됩니다.</b><br />수첩과 추적 정보는 서버 사용자별 캐릭터 공용 JSON 파일(`files/map-notebook-<해시>.json`)에 저장되어 같은 캐릭터의 다른 채팅과 PC와 모바일에서도 이어서 볼 수 있습니다.

기존 settings.json의 공용 수첩은 새 파일과 복구 백업을 검증한 뒤에만 정리합니다.<br />파일이 누락됐거나 이전 버전과의 충돌이나 저장 오류가 확인되면 저장을 중단합니다.<br />다른 기기에서 거의 동시에 저장하면 마지막 변경이 현재 수첩에 표시될 수 있으며, 각 변경은 복구본에 남습니다.<br />다른 기기에서 수정했다면 새로고침 후 사용해 주세요.

---

### 9. 필요할 때 새로고침하거나 되돌리기

**상단 지도 이어서 갱신**

최근 RP와 기존 지도를 읽어 세계를 이어 갱신합니다.

**새 지도 생성**

확인 후 기존 지도와 별도로 새 지도를 만듭니다.<br />수첩과 RP 반영 정보는 그대로 남습니다.

**장소 카드의 🔄**

선택한 장소 하나만 다시 확인합니다.

**↩️**

전체 지도 또는 장소 하나를 새로고침하기 직전 상태로 되돌립니다.

직전 지도는 현재 채팅에 하나만 남습니다.<br />되돌리기를 사용하면 그 복구 기록은 사라집니다.

<b>캐릭터 공용 지도 데이터 정리</b>도 확장 관리에서 사용할 수 있습니다.<br />정리할 캐릭터를 선택하면 해당 캐릭터의 <b>수첩과 반영 정보, 발자국 상세, 추적 인물과 이전 동선, 장소 추천, 인물 검색 기록</b>을 지웁니다.<br />대신 각 채팅에 저장된 현재 지도, 직전 지도, 발견 표식은 그대로 두고, 지도 테마와 API 연결 설정도 유지합니다.<br />현재 캐릭터의 RP 반영 정보는 정리 직후 다음 답변의 참고 맥락에서도 빠집니다.

---

### AI가 호출되는 순간

- <b>AI를 사용함:</b> 새 지도 생성, 지도 이어서 갱신, 장소 새로고침, 지도에 없는 인물 찾기, 장소 찾기, 탐색, 추적 인물 갱신
- <b>상세 정보가 없거나 현재 위치 신호와 맞지 않을 때 사용함:</b> 발자국의 상세 정보
- <b>AI를 사용하지 않음:</b> 저장된 지도, 장소, 인물 정보 다시 열기, 반영 및 수집 방식 변경

### 끝

- 지도는 현재 RP와 캐릭터 정보를 바탕으로 만들지만, 직접 나오지 않은 주변 정보는 AI가 추정하거나 새로 제안할 수 있습니다.
- 생성된 장소와 퀘스트는 확정 설정이 아닙니다.<br />마음에 드는 것만 골라 반영하면 됩니다.
- 답변이 생성되지 않으면 선택한 연결 프로필이 아직 존재하는지와 현재 연결 상태를 먼저 확인합니다.
- 인물 정보를 읽는 동안 지도가 새로 생성되면, 이전 지도 기준으로 늦게 도착한 결과는 현재 지도에 저장되지 않습니다.
- 문제가 생기면 확장 설정의 디버그 로그를 복사할 수 있습니다.<br />공유하기 전 대화 내용이나 개인 정보가 포함되어 있지 않은지 확인해서 제게 주세요.

---

## Copyright & License

Copyright © 2026 AmbasaS2  
Licensed under the GNU Affero General Public License v3.0.  
https://github.com/AmbasaS2

The full license text is provided in the `LICENSE` file.
