/*
 * JtPatchActions.cpp — see JtPatchActions.h. Behaviour copied from the RmlUi
 * editor (PluginEditor.cpp) so both editors do the same thing.
 */

#include "JtPatchActions.h"
#include "PluginProcessor.h"
#include "PatchLibraryBrowser.h"
#include "JP8000SyxImporter.h"
#include "gen/JtParamTable.h"

namespace jt
{

JtPatchActions::JtPatchActions(JT8000ControllerProcessor& proc, juce::Component& owner)
    : _proc(proc), _owner(owner)
{
}

JtPatchActions::~JtPatchActions() = default;

bool JtPatchActions::run(const juce::String& action)
{
    if      (action == "init")    initPatch();
    else if (action == "load")    loadPatchFile();
    else if (action == "save")    savePatchFile();
    else if (action == "sendall") _proc.sendBankDump();
    else if (action == "library") showLibrary();
    else return false;
    return true;
}

void JtPatchActions::layout()
{
    if (_library != nullptr)
        _library->setBounds(_owner.getLocalBounds());
}

// -----------------------------------------------------------------------------
// INIT: patch-scope params to their defaults (performance/global untouched),
// then one SEND ALL — identical to the RmlUi editor.
// -----------------------------------------------------------------------------
void JtPatchActions::initPatch()
{
    _proc._suppressEcho.store(true);
    for (int i = 0; i < JtParams::kNumParams; ++i)
    {
        const auto& p = JtParams::kParams[i];
        if (! JtParams::isPatchScope(p.scope))
            continue;
        if (auto* param = _proc.apvts.getParameter(p.juceId))
            param->setValueNotifyingHost(param->convertTo0to1(p.def));
    }
    _proc.setPatchName("INIT PATCH");
    _proc._suppressEcho.store(false);

    _proc.sendBankDump();
    if (onPatchChanged) onPatchChanged();
}

// -----------------------------------------------------------------------------
// LOAD / SAVE .jt8k (the APVTS state as XML).
// -----------------------------------------------------------------------------
void JtPatchActions::loadPatchFile()
{
    _fileChooser = std::make_unique<juce::FileChooser>(
        "Load JT-8000 Patch",
        juce::File::getSpecialLocation(juce::File::userDesktopDirectory),
        "*.jt8k");

    juce::WeakReference<JtPatchActions> weak(this);
    _fileChooser->launchAsync(
        juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
        [weak](const juce::FileChooser& fc)
        {
            auto* self = weak.get();
            if (self == nullptr) return;                 // editor closed meanwhile
            const auto results = fc.getResults();
            if (results.isEmpty()) return;

            const auto file = results.getFirst();
            const auto xml  = juce::XmlDocument::parse(file);
            if (xml == nullptr)
            {
                juce::AlertWindow::showMessageBoxAsync(juce::MessageBoxIconType::WarningIcon,
                    "Load Failed", "Could not parse " + file.getFileName());
                return;
            }
            if (! xml->hasTagName(self->_proc.apvts.state.getType()))
            {
                juce::AlertWindow::showMessageBoxAsync(juce::MessageBoxIconType::WarningIcon,
                    "Invalid File", file.getFileName() + " is not a valid JT-8000 patch.");
                return;
            }

            self->_proc.apvts.replaceState(juce::ValueTree::fromXml(*xml));
            if (self->_proc.getPatchName().isEmpty())
                self->_proc.setPatchName(file.getFileNameWithoutExtension());

            // replaceState doesn't fire parameterChanged: push the new state.
            self->_proc.sendBankDump();
            if (self->onPatchChanged) self->onPatchChanged();
        });
}

void JtPatchActions::savePatchFile()
{
    _fileChooser = std::make_unique<juce::FileChooser>(
        "Save JT-8000 Patch",
        juce::File::getSpecialLocation(juce::File::userDesktopDirectory),
        "*.jt8k");

    juce::WeakReference<JtPatchActions> weak(this);
    _fileChooser->launchAsync(
        juce::FileBrowserComponent::saveMode | juce::FileBrowserComponent::canSelectFiles,
        [weak](const juce::FileChooser& fc)
        {
            auto* self = weak.get();
            if (self == nullptr) return;
            const auto results = fc.getResults();
            if (results.isEmpty()) return;

            auto file = results.getFirst();
            if (! file.hasFileExtension("jt8k"))
                file = file.withFileExtension("jt8k");

            self->_proc.setPatchName(file.getFileNameWithoutExtension());
            const auto xml = self->_proc.apvts.copyState().createXml();
            if (xml != nullptr && ! xml->writeTo(file))
                juce::AlertWindow::showMessageBoxAsync(juce::MessageBoxIconType::WarningIcon,
                    "Save Failed", "Could not write to " + file.getFileName());
            if (self->onPatchChanged) self->onPatchChanged();
        });
}

// -----------------------------------------------------------------------------
// LIBRARY: the existing .syx/.mid browser, same load paths as the RmlUi editor.
// The library folder is a user preference shared with the RmlUi editor.
// -----------------------------------------------------------------------------
juce::File JtPatchActions::lastLibraryFolder()
{
    juce::PropertiesFile::Options o;
    o.applicationName     = "JT8000";
    o.filenameSuffix      = "settings";
    o.osxLibrarySubFolder = "Application Support";
    o.folderName          = "JT8000";
    juce::PropertiesFile props(o);

    const juce::String saved = props.getValue("libraryFolder");
    const juce::File f(saved);
    if (saved.isNotEmpty() && f.isDirectory())
        return f;
    return juce::File::getSpecialLocation(juce::File::userDesktopDirectory);
}

void JtPatchActions::setLastLibraryFolder(const juce::File& folder)
{
    if (! folder.isDirectory()) return;
    juce::PropertiesFile::Options o;
    o.applicationName     = "JT8000";
    o.filenameSuffix      = "settings";
    o.osxLibrarySubFolder = "Application Support";
    o.folderName          = "JT8000";
    juce::PropertiesFile props(o);
    props.setValue("libraryFolder", folder.getFullPathName());
    props.saveIfNeeded();
}

void JtPatchActions::showLibrary()
{
    if (_library != nullptr)                        // hidden but not yet destroyed
    {
        _library->setVisible(true);
        _library->toFront(true);
        if (onLibraryShown) onLibraryShown();
        return;
    }

    _library = std::make_unique<PatchLibraryBrowser>();

    _library->onLoadPatch =
        [this](const JP8000SyxImporter::Patch& patch, JP8000SyxImporter::LoadTarget target)
        {
            JP8000SyxImporter::loadPatchToLayer(_proc, patch, target);
            if (onPatchChanged) onPatchChanged();
        };

    _library->onLoadPerformance =
        [this](const JP8000SyxImporter::Performance& perf)
        {
            JP8000SyxImporter::loadPerformance(_proc, perf);
            if (onPatchChanged) onPatchChanged();
        };

    // Runs inside the browser's Close click: hide now, destroy on the next
    // message-loop turn (destroying here would free the running callback).
    _library->onCloseRequested =
        [this]
        {
            if (_library != nullptr)
                _library->setVisible(false);
            if (onLibraryHidden) onLibraryHidden();

            juce::WeakReference<JtPatchActions> weak(this);
            juce::MessageManager::callAsync([weak]
            {
                if (auto* self = weak.get())
                    self->_library.reset();
            });
        };

    _library->onChangeFolderRequested = [this] { chooseLibraryFolder(); };

    _owner.addAndMakeVisible(_library.get());
    layout();
    _library->setFolder(lastLibraryFolder());
    if (onLibraryShown) onLibraryShown();
}

void JtPatchActions::chooseLibraryFolder()
{
    _fileChooser = std::make_unique<juce::FileChooser>("Choose patch library folder",
                                                       lastLibraryFolder());
    juce::WeakReference<JtPatchActions> weak(this);
    _fileChooser->launchAsync(
        juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectDirectories,
        [weak](const juce::FileChooser& fc)
        {
            auto* self = weak.get();
            if (self == nullptr) return;
            const auto results = fc.getResults();
            if (results.isEmpty()) return;
            const auto folder = results.getFirst();
            if (! folder.isDirectory()) return;

            setLastLibraryFolder(folder);
            if (self->_library != nullptr)
                self->_library->setFolder(folder);
        });
}

} // namespace jt
