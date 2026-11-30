/*
 * JtPatchActions.h — patch-bar actions for the web editor (JT_UI_WEB).
 *
 * INIT / LOAD / SAVE / SEND ALL / LIBRARY, with the same behaviour as the
 * RmlUi editor (PluginEditor.cpp initPatch / loadPatchFile / savePatchFile /
 * showLibrary). Kept in its own class so the web editor stays a thin bridge,
 * and so the RmlUi editor can move onto it later instead of keeping a copy.
 *
 * The library browser is a native JUCE component. A WebView2 window always
 * draws on top of JUCE components, so the owner hides the web view while the
 * browser is open (onLibraryShown / onLibraryHidden).
 *
 * Message thread only.
 */

#pragma once

#include <juce_gui_basics/juce_gui_basics.h>
#include <functional>
#include <memory>

class JT8000ControllerProcessor;
class PatchLibraryBrowser;

namespace jt
{

class JtPatchActions
{
public:
    /* owner: the editor the library browser is added to (full size). */
    JtPatchActions(JT8000ControllerProcessor& proc, juce::Component& owner);
    ~JtPatchActions();

    /* Run one action by name: "init", "load", "save", "sendall", "library".
     * Unknown names are ignored. Returns true if the name was known. */
    bool run(const juce::String& action);

    /* Called after anything that changes the patch name (init, load, library
     * load), so the page can update its display. */
    std::function<void()> onPatchChanged;

    /* Library browser shown / hidden (the owner hides / shows its web view). */
    std::function<void()> onLibraryShown;
    std::function<void()> onLibraryHidden;

    /* Keep the browser sized to the owner (call from the owner's resized()). */
    void layout();

private:
    void initPatch();
    void loadPatchFile();
    void savePatchFile();
    void showLibrary();
    void chooseLibraryFolder();

    static juce::File lastLibraryFolder();
    static void       setLastLibraryFolder(const juce::File& folder);

    JT8000ControllerProcessor&           _proc;
    juce::Component&                     _owner;
    std::unique_ptr<juce::FileChooser>   _fileChooser;     // must outlive launchAsync
    std::unique_ptr<PatchLibraryBrowser> _library;

    JUCE_DECLARE_WEAK_REFERENCEABLE(JtPatchActions)
    JUCE_DECLARE_NON_COPYABLE(JtPatchActions)
};

} // namespace jt
