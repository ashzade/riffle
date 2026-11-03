 Audit: docs/media.md vs. the actual implementation                                     
                                                                                        
 ### Key architectural finding                                                          
                                                                                        
 docs/media.md describes a static, pre-planned 20-card media schedule (10 short videos, 
 7 high-res images, 3 text cards, in a fixed order). The app is not built that way — it 
 has a dynamic server-side feed engine:                                                 
                                                                                        
 1. The "20-card feed" is a live pool, not a fixed sequence                             
     - server/contentPool.ts builds the pool at runtime: 3-5 seed topic cards (from     
       src/data/seedTopics.ts via createSeedCard — note: the seed cards have no         
       mediaType/mediaTier/videoUrl at all, so every seed card becomes a Tier 4 image)  
       + 60+ newly discovered Wikipedia cards from 4 narrative categories.              
     - Target pool: 80-120 cards, refreshed every 24 hours.                             
     - server/feedEngine.ts::generateFeed() serves limit cards (default 10) per         
       request, with scoring/trending/control logic, round-robin category mixing, and   
       recycling of previously seen cards.                                              
     - In other words, there's no guaranteed ordering of video/image/text within the 20 
       cards the user sees. The 50/35/15 ratio isn't enforced anywhere in code.         
                                                                                        
 2. The media ratio isn't enforced                                                      
     - Nowhere in code is there any guarantee of 10 video / 7 image / 3 text per 20.    
     - The doc says "50% short videos," but the actual live pool is mostly Tier 4       
       images (out of the 60+ discovered cards, most are images unless the video search 
       succeeds). Current persisted pool: 9 cards, 4 video / 4 image / 1 text           
       (44/44/12%).                                                                     
     - Seed topics: 9 out of 54 cards have media (the *_01 hero cards), all images —    
       zero video.                                                                      
     - So the only structural rhythm that is enforced is a soft pacing idea:            
       createCardFromPage picks one "pace card" out of every 6 as text_dominant (the    
       doc's "one text pacing card every 6" is the closest match to the implementation  
       — this is actually implemented on a per-topic basis, not per-20-card batch).     
                                                                                        
 3. Media tier system matches the doc, with one notable difference in the tier names    
     - The doc's tiers: 1 (Wikimedia video), 2 (NASA), 3 (YouTube CC iframe), 4         
       (high-res image + text cards). The code's SmartScrollMediaTier = 1|2|3|4 matches 
       exactly, and the SmartScrollMediaViewer component's comments literally map to    
       tiers 1/2/3/4 as documented.                                                     
     - Client UI badges: Tier 1 "Commons Video", Tier 2 "NASA Footage", Tier 3 "YouTube 
       CC Explainer", Tier 4 "Public Domain Archive".                                   
                                                                                        
 4. Direct video over iframe: implemented ✓                                             
     - resolveMediaForCard prefers verified topic videos → direct search on Wikimedia   
       Commons → direct NASA mp4 → YouTube CC (only if YOUTUBE_API_KEY is set) → image  
       fallback.                                                                        
     - SmartScrollMediaViewer renders <video> for Tiers 1/2 (with a server-side         
       /api/proxy-video fallback), and uses <iframe> only for Tier 3.                   
     - One caveat: Tier 3 YouTube cards can never be a "short video" (≤60s) per the doc 
       — the YouTube search uses videoDuration=short (under 4 minutes), not ≤60s. Minor 
       discrepancy.                                                                     
                                                                                        
 5. The "verified topic video" table in mediaResolver doesn't match the doc's 10 video  
    slots                                                                               
     - The doc specifies exactly which 10 topics get video (Antikythera, Hypatia,       
       Voynich, Kola, Mansa Musa, Ibn Battuta, Tunguska, Praetorian Guard, Ada          
       Lovelace, + one more).                                                           
     - Code's VERIFIED_TOPIC_VIDEOS: antikythera, hypatia, voynich, kola, mansa_musa,   
       ibn_battuta, tunguska, praetorian, ada_lovelace… I've only looked at some. The   
       topics roughly match the doc's video list, but:                                  
         - Mansa Musa has no verified video in the code — but the doc lists "Mansa      
           Musa's 1324 Caravan" as a video (Tier 1, 35s, "Aerial footage of camels      
           crossing the Sahara Dunes"). Yet in data/contentPool.json the Mansa Musa     
           card is a Tier 4 image. So the doc's claim that Mansa Musa gets a 35s        
           Commons video is not reflected in the curated table.                         
         - Ibn Battuta — the doc lists him as a video (40s), but in the persisted pool  
           it's a Tier 4 text_dominant card. (The verified table probably has           
           ibn_battuta, but text_dominant short-circuits before the video lookup.)      
     - Serious topic-relevance violation in the curated table:                          
         - antikythera → Coventry_lady_Godiva_clock.webm — a Lady Godiva clock in       
           Coventry! The thumbnail is of the Antikythera fragment, but the video is a   
           completely different clock. The caption claims "bronze gear meshing and      
           escapement motion study." This is exactly the kind of "generic / irrelevant  
           video" the doc says "must never be played" — and worse, the video doesn't    
           depict the subject matter at all.                                            
         - tunguska → NASA "Aurora" footage (Steve / airglow aurora), captioned         
           "atmospheric shockwave dynamics and hypersonic airglow entry" — that video   
           is of an aurora, not of a Tunguska airburst. Irrelevant.                     
         - praetorian → Mars_Exploration_Rover_2013_Arteaser_Tour.mp4 — a Mars rover    
           tour for a card about the Praetorian Guard / Nero! Wildly off-topic.         
         - voynich → NASA "Aurora" (again) — completely off-topic for a medieval        
           manuscript.                                                                  
         - hypatia → NASA "Juno" (Jupiter) video for the Hypatia of Alexandria card.    
           Off-topic.                                                                   
         - ibn_battuta → NASA "ISS" footage for a 14th-century Moroccan traveler.       
           Off-topic.                                                                   
         - These directly violate the doc's guardrails: "No generic/irrelevant videos   
           are ever played" and the NASA tier is described as "only for space/science   
           topics."                                                                     
     - Interesting detail: the NASA search function has a stopword filter to avoid      
       generic matches, and the searchNasaVideo path is only triggered when             
       category+title matches space-related keywords. But the VERIFIED_TOPIC_VIDEOS     
       table bypasses all of that with hardcoded, clearly wrong assignments.            
                                                                                        
 6. License compliance — the doc requires all media to be public domain / CC0 / CC BY / 
    CC BY-SA.                                                                           
     - Code always attaches attribution strings, but never actually verifies the        
       license of the returned file. searchWikimediaVideo returns attribution:          
       'Wikimedia Commons / CC BY-SA' regardless of the actual file's license (could be 
       CC BY 2.0, GFDL, all rights reserved…). NASA is public domain (no issue).        
       YouTube CC (no issue, verified via API param videoLicense=creativeCommon).       
     - The Commons path should filter by license in the API (e.g., generator=search +   
       prop=imageinfo&iiprop=extmetadata and check LicenseShortName) — currently it     
       doesn't.                                                                         
     - Also, the Tier 4 fallback attribution claims "Wikimedia Commons / Public Domain" 
       for any fallback image (the fallbackImageUrl from the Wikipedia page) — the      
       page's lead image may be CC BY, not public domain. The attribution is a blanket  
       claim, not verified.                                                             
                                                                                        
 7. The text-card rule matches in spirit, with a scope difference                       
     - Doc: "3 text cards every 20." Implementation: one text_dominant pace card per ~6 
       cards within each topic batch (in the seed, per seed topic) — and there's a      
       text_dominant guard that forces mediaTier: 4. Close, but it's not a per-20-feed  
       guarantee.                                                                       
                                                                                        
 8. The "no AI/LLM text" and "unmodified Wikipedia text" rules                          
     - The seed data (src/data/seedTopics.ts) contains hand-written/paraphrased         
       extractText values (e.g., "this corroded bronze device contained over 30         
       precision bronze meshing gears…") — not verbatim Wikipedia text. The doc demands 
       "unmodified Wikipedia-derived text blocks." The dynamically generated cards (via 
       extractSectionParagraphs / cleanText) do use verbatim extracted section text ✓.  
     - So the static seed content violates the "unmodified" rule (it's polished         
       marketing-style writing, and the "statement" fact cards are also paraphrased,    
       with boldEmphasisPhrase).                                                        
     - Also, the cleanText function strips [citation needed] etc. — a modification, but 
       a reasonable one.                                                                
                                                                                        
 9. Stubs / raw timelines / intro filtering                                             
     - generateCardFromPage does implement intro skipping (only section headers), stub  
       filtering (isStubPage checks the stub template in the body), and the section     
       quality filter (min 2 paragraphs, 300+ words). ✓ Matches the doc.                
     - The doc says sections must have 300+ words. The code uses totalWords >= 300 ✓.   
                                                                                        
 10. aspectRatio: The doc doesn't mention aspect ratio. The type has aspectRatio?:      
     string — set only on text_dominant seed cards ('3/4'). The media viewer uses a     
     fixed aspect-[16/10] container. No issue.                                          
                                                                                        
 11. Feed length: the doc's "20-card feed" vs. the code's limit default 10. The         
     client's feedService.ts — I haven't fully read it, but the server's default is     
     limit=10. The doc's 20-card structure has no counterpart. The frontend's infinite  
     scroll accumulates 10 at a time.                                                   
                                                                                        
 ### What to update:                                                                    
                                                                                        
 Option A (update the doc to match reality):                                            
 - Rewrite media.md as a tiered resolution pipeline doc instead of a fixed 20-card      
   schedule.                                                                            
 - Document the 24-hour refresh, pool size 80-120, the round-robin category mixing, and 
   the trending/control slotting.                                                       
 - Fix the 10-video table: replace with what the code actually guarantees               
   (verified-topic table), or delete the per-topic guarantees.                          
                                                                                        
 Option B (update the code to match the doc):                                           
 - Add a per-request media-ratio enforcer (e.g., for each batch of 20: up to 10 video,  
   7 image, 3 text — the doc's exact ratio).                                            
 - Fix / delete the bogus verified-topic videos (Mars for the Praetorian Guard, etc.).  
 - Add license verification on the Commons path.                                        
 - Replace the paraphrased seed text with verbatim Wikipedia extracts (or delete the    
   seed and rely on the pool).                                                          
                                                                                        
 Also a note on the tier mismatch: the doc's Tier 3 is "YouTube CC iframe," and the     
 code uses videoDuration=short (<4 minutes), but the doc says "short video ≤60          
 seconds." And the doc says "video: 10 cards… short loop video," but the NASA mp4       
 (e.g., the Juno flyby) may be much longer than 60 seconds — there's no duration cap in 
 the code.      